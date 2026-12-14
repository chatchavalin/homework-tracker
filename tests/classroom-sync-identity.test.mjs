import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { idForUid, parseICSAll, parseICSDate } from '../api/classroom-sync.js';

const SECRET = 'test-secret';
const ICS = `BEGIN:VCALENDAR
BEGIN:VEVENT
UID:assign-1@classroom
SUMMARY:Math worksheet page 20
DTSTART;VALUE=DATE:20261214
DTEND;VALUE=DATE:20261215
END:VEVENT
BEGIN:VEVENT
UID:assign-2@classroom
SUMMARY:Science poster
DTSTART;TZID=Asia/Bangkok:20261215T003000
DTEND;TZID=Asia/Bangkok:20261215T013000
END:VEVENT
END:VCALENDAR`.replace(/\n/g, '\r\n');

function withEnv(overrides = {}) {
  const saved = {};
  const env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon-test', CLASSROOM_ICS_URL: 'https://feed.test/private-abc.ics', CLASSROOM_INTAKE_SECRET: SECRET, ...overrides };
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

function fakeRes() {
  const rec = { status: null, body: null };
  return { rec, status(code) { rec.status = code; return this; }, json(body) { rec.body = body; return this; } };
}

function fakeFetch({ ics = ICS, existing = [], icsOk = true, existingOk = true, insertOk = true, patchOk = true } = {}) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ url: String(url), method, body: opts.body ? JSON.parse(opts.body) : null });
    if (String(url).startsWith('https://feed.test')) {
      return { ok: icsOk, status: icsOk ? 200 : 500, text: async () => ics };
    }
    if (String(url).includes('/rest/v1/tasks?source=eq.classroom')) {
      return { ok: existingOk, status: existingOk ? 200 : 500, json: async () => (existingOk ? existing : { message: 'boom' }), text: async () => 'boom' };
    }
    if (method === 'POST') return { ok: insertOk, status: insertOk ? 201 : 400, text: async () => (insertOk ? '' : 'insert boom') };
    if (method === 'PATCH') return { ok: patchOk, status: patchOk ? 204 : 500, text: async () => (patchOk ? '' : 'patch boom') };
    return { ok: false, status: 404, text: async () => 'not found' };
  };
  return { fn, calls };
}

async function run({ fetchOpts, query = { key: SECRET }, headers = {} } = {}) {
  const { fn, calls } = fakeFetch(fetchOpts);
  const original = globalThis.fetch;
  globalThis.fetch = fn;
  try {
    const res = fakeRes();
    await handler({ query, headers }, res);
    return { ...res.rec, calls };
  } finally {
    globalThis.fetch = original;
  }
}

test('refuses to run without configuration', async () => {
  const restore = withEnv({ CLASSROOM_ICS_URL: undefined });
  try {
    const r = await run();
    assert.equal(r.status, 503);
    assert.equal(r.calls.length, 0, 'no feed fetch without configuration');
  } finally { restore(); }
});

test('rejects an unauthenticated caller and never touches the feed', async () => {
  const restore = withEnv();
  try {
    for (const attempt of [{ query: {} }, { query: { key: 'wrong' } }, { query: {}, headers: { 'x-intake-secret': 'nope' } }]) {
      const r = await run(attempt);
      assert.equal(r.status, 401);
      assert.equal(r.calls.length, 0);
    }
    const ok = await run({ query: {}, headers: { 'x-intake-secret': SECRET } });
    assert.equal(ok.status, 200, 'header secret is accepted');
  } finally { restore(); }
});

test('a failed duplicate lookup fails closed without writing', async () => {
  const restore = withEnv();
  try {
    for (const fetchOpts of [{ existingOk: false }, { existing: { message: 'not an array' } }]) {
      const r = await run({ fetchOpts });
      assert.equal(r.status, 503);
      assert.ok(!r.calls.some(c => c.method === 'POST' || c.method === 'PATCH'), 'no writes after a failed lookup');
    }
  } finally { restore(); }
});

test('debug mode returns aggregate counts only', async () => {
  const restore = withEnv();
  try {
    const r = await run({ query: { key: SECRET, debug: '1' } });
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.body);
    assert.ok(!/Math worksheet|Science poster|2026-12-1/.test(text), 'no titles or dates in debug output');
    assert.equal(r.body.parsedWithDates, 2);
    assert.equal(r.body.mode, 'debug');
  } finally { restore(); }
});

test('rescheduling a known assignment updates its due date and keeps completion', async () => {
  const restore = withEnv();
  try {
    const rescheduled = ICS.replace('DTSTART;VALUE=DATE:20261214', 'DTSTART;VALUE=DATE:20261220')
      .replace('DTEND;VALUE=DATE:20261215', 'DTEND;VALUE=DATE:20261221');
    const existingId = idForUid('assign-1@classroom', 'miki');
    const r = await run({
      fetchOpts: {
        ics: rescheduled,
        existing: [
          { id: existingId, due_date: '2026-12-14', parsed_title: 'Math worksheet page 20' },
          { id: idForUid('assign-2@classroom', 'miki'), due_date: '2026-12-15', parsed_title: 'Science poster' }
        ]
      }
    });
    assert.equal(r.status, 200);
    const patches = r.calls.filter(c => c.method === 'PATCH');
    assert.equal(patches.length, 1, 'only the rescheduled event is patched');
    assert.equal(patches[0].body.due_date, '2026-12-20');
    assert.ok(!('is_done' in patches[0].body), 'completion must not be reset by a reschedule');
    assert.ok(!r.calls.some(c => c.method === 'POST'), 'nothing new to insert');
    assert.equal(r.body.updated, 1);
  } finally { restore(); }
});

test('repeating the same UID in one feed inserts a single task', async () => {
  const restore = withEnv();
  try {
    const dup = ICS.replace('END:VCALENDAR', ICS.slice(ICS.indexOf('BEGIN:VEVENT'), ICS.indexOf('END:VEVENT') + 'END:VEVENT'.length) + '\r\nEND:VCALENDAR');
    const r = await run({ fetchOpts: { ics: dup } });
    assert.equal(r.status, 200);
    const posts = r.calls.filter(c => c.method === 'POST');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.length, 2, 'two distinct assignments, one row each');
    const ids = posts[0].body.map(t => t.id);
    assert.equal(new Set(ids).size, ids.length, 'identities are unique');
  } finally { restore(); }
});

test('identities are stable per child and independent across children', () => {
  const a1 = idForUid('assign-1@classroom', 'miki');
  const a2 = idForUid('assign-1@classroom', 'miki');
  const b = idForUid('assign-1@classroom', 'ryuji');
  assert.equal(a1, a2, 'same child + same UID is the same task');
  assert.notEqual(a1, b, 'a shared calendar event stays independent per child');
  assert.match(a1, /^gcu[a-z0-9]+$/);
});

test('timed values land on the Bangkok calendar date', () => {
  const fromUtc = parseICSDate('20261214T173000Z');
  assert.equal(fromUtc.toISOString().slice(0, 10), '2026-12-15', '17:30Z is 00:30 next day in Bangkok');

  const fromTzid = parseICSDate('20261215T003000', false, 'Asia/Bangkok');
  assert.equal(fromTzid.toISOString().slice(0, 10), '2026-12-15');

  const allDayEnd = parseICSDate('20261216', true);
  assert.equal(allDayEnd.toISOString().slice(0, 10), '2026-12-15', 'all-day DTEND is exclusive');

  const floating = parseICSDate('20261215T080000');
  assert.equal(floating.toISOString().slice(0, 10), '2026-12-15');
});

test('the parser keeps TZID and UID from the feed', () => {
  const events = parseICSAll(ICS);
  assert.equal(events.length, 2);
  assert.equal(events[0].uid, 'assign-1@classroom');
  assert.equal(events[1].uid, 'assign-2@classroom');
  assert.equal(events[1].dtstartTz, 'Asia/Bangkok');
  assert.equal(events[1].due.toISOString().slice(0, 10), '2026-12-15');
});
