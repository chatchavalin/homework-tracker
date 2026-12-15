import test from 'node:test';
import assert from 'node:assert/strict';
import classroom from '../api/classroom-intake.js';
import exam from '../api/exam-intake.js';

// This test file runs in its own node:test process; never use real settings or fetch.
Object.assign(process.env, { SUPABASE_URL: 'https://intake.invalid', SUPABASE_ANON_KEY: 'fixture', CLASSROOM_INTAKE_SECRET: 'fixture-secret' });
const query = { kid: 'miki', title: 'Reading', name: 'Math', date: '2026-06-24', event_id: 'shared+event' };
const response = { status(code) { assert.equal(code, 200); return this; }, json(value) { return value; } };

for (const [name, handler] of Object.entries({ classroom, exam })) {
  for (const [kind, lookup] of Object.entries({
    http: () => new Response('[]', { status: 503 }),
    malformed: () => new Response('{'),
    object: () => Response.json({}),
    network: () => { throw new Error('offline'); },
  })) {
    test(`${name}: ${kind} lookup failure never writes`, async t => {
      const methods = [];
      t.mock.method(globalThis, 'fetch', (_url, opts) => {
        methods.push(opts.method || 'GET');
        return lookup();
      });
      assert.equal((await handler({ method: 'GET', query, headers: { authorization: 'Bearer fixture-secret' } }, response)).ok, false);
      assert.deepEqual(methods, ['GET']);
    });
  }
}

test('shared calendar event inserts, skips and updates independently per child', async t => {
  const rows = [];
  const methods = [];
  t.mock.method(globalThis, 'fetch', (url, opts) => {
    const params = new URL(url).searchParams;
    const method = opts.method || 'GET';
    methods.push(method);
    const matches = rows.filter(row => [...params].every(([k, v]) => k === 'select' || v === `eq.${row[k]}`));
    if (method === 'GET') return Response.json(matches);
    if (method === 'POST') rows.push(JSON.parse(opts.body));
    if (method === 'PATCH') {
      assert.equal(params.get('kid_id'), 'eq.miki');
      matches.forEach(row => Object.assign(row, JSON.parse(opts.body)));
    }
    return new Response(null, { status: 204 });
  });
  const run = overrides => exam({ method: 'GET', query: { ...query, ...overrides }, headers: { authorization: 'Bearer fixture-secret' } }, response);
  assert.ok((await run({ kid: 'ryuji' })).added);
  assert.ok((await run({})).added);
  assert.equal((await run({})).skipped, 'up-to-date');
  assert.ok((await run({ name: 'Updated' })).updated);
  assert.deepEqual(rows.map(r => [r.kid_id, r.name]), [['ryuji', 'Math'], ['miki', 'Updated']]);
  assert.deepEqual(methods, ['GET', 'POST', 'GET', 'POST', 'GET', 'GET', 'PATCH']);
});
