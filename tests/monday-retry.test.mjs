import test from 'node:test';
import assert from 'node:assert/strict';
import notify from '../api/notify.js';
import reset from '../api/reset-weekly.js';

const monday = '2026-07-12T17:00:00.000Z';
function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(monday) });
  const env = process.env;
  process.env = { SUPABASE_URL: 'https://db.invalid', SUPABASE_ANON_KEY: 'fake',
    TELEGRAM_BOT_TOKEN: 'fake', TELEGRAM_CHAT_DAD: 'A', TELEGRAM_CHAT_MUM: 'B', CRON_SECRET: 'cron-fixture' };
  t.after(() => { process.env = env; });
  const sends = [], writes = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const q = new URL(url).searchParams;
    if (init.method === 'POST') {
      const id = JSON.parse(init.body).chat_id;
      sends.push(id);
      return options.send?.(id, sends.length) ?? Response.json({ ok: true });
    }
    if (init.method === 'PATCH') {
      writes.push({ q, body: JSON.parse(init.body) });
      if (options.failPatch) return new Response(null, {status: 503});
      // Row was completed after the read: conditional UPDATE matches nothing.
      return Response.json(q.get('id') === 'eq.race' ? [] : [{id:'old'}]);
    }
    if (q.has('repeat')) return Response.json([
      {id:'old', repeat_dow: 0, done_at:'2026-07-12T16:59:59Z'},
      {id:'current', done_at:monday}, {id:'race', done_at:null}
    ]);
    return Response.json([], { status: options.failRead ? 503 : 200 });
  });
  return { sends, writes, run: handler => handler({method:'GET', headers:{authorization:'Bearer cron-fixture'}, query:{mode:'morning'}}, {
    status(code) { return {json: body => ({code, ...body})}; }
  }) };
}

for (const handler of [reset, notify]) {
  const name = handler === reset ? 'reset' : 'notify';
  test(name + ' preserves Bangkok Monday and racing completions', async t => {
    const {run, writes} = setup(t);
    const result = await run(handler);
    assert.equal(result.code, 200);
    assert.deepEqual(writes.map(x => x.q.get('id')), ['eq.old','eq.race']);
    for (const {q} of writes) {
      assert.equal(q.get('repeat'), 'eq.weekly');
      assert.equal(q.get('or'), `(done_at.is.null,done_at.lt.${monday})`);
    }
    assert.deepEqual(writes[0].body, {is_done:false, done_at:null, due_date:'2026-07-19'});
    if (handler === reset) assert.equal(result.reset, 1);
  });
  test(name + ' reports reset failure before sending', async t => {
    const {run, sends} = setup(t, {failPatch:true});
    assert.equal((await run(handler)).code, 502);
    assert.deepEqual(sends, []);
  });
}

test('failed summary read never sends', async t => {
  const {run, sends} = setup(t, { failRead: true });
  assert.equal((await run(notify)).code, 502);
  assert.deepEqual(sends, []);
});

test('retry only explicitly rejected transient send', async t => {
  const {run, sends} = setup(t, { send: (id, count) => id === 'B' && count === 2
    ? Response.json({ok:false, error_code:503}, {status:503}) : undefined });
  const result = await run(notify);
  assert.deepEqual(sends, ['A','B','B']);
  assert.equal(result.sent, 2);
  assert.equal(result.success, true);
});

for (const send of [function permanent() { return Response.json({ok:false, error_code:400}); },
  function ambiguous() { throw new Error('ambiguous'); },
  function badHttp() { return Response.json({ok:true}, {status:502}); }]) {
  test('no replay on permanent or ambiguous delivery: ' + send.name, async t => {
    const {run, sends} = setup(t, { send: id => id === 'B' ? send() : undefined });
    const result = await run(notify);
    assert.equal(result.success, false);
    assert.equal(result.sent, 1);
    assert.deepEqual(sends, ['A','B']);
  });
}
