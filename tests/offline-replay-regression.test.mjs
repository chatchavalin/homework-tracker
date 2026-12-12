import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const replaySource = html.slice(html.indexOf('\n}', html.indexOf('function updateSyncStatusUI()')) + 2, html.indexOf('function loadFromLocal()'));
const item = (op_id, op, id, table = 'tasks') => ({ op_id, op, table, entity_id: id, payload: { id }, status: 'pending' });
function setup(queue, send) {
  const ctx = vm.createContext({ USE_LOCAL: false, getPendingMutations: () => structuredClone(queue),
    savePendingMutations: q => queue.splice(0, queue.length, ...structuredClone(q)),
    sb: { from: t => ({ insert: p => send(t, 'insert', p.id), update: () => ({ eq: (_, id) => send(t, 'update', id) }), delete: () => ({ eq: (_, id) => send(t, 'delete', id) }) }) } });
  return vm.runInContext(replaySource + '\nreplayPendingMutations', ctx);
}

test('concurrent retries send once and retain operations appended during replay', async () => {
  const queue = [item('first', 'insert', 'a')];
  let calls = 0, release;
  const gate = new Promise(r => { release = r; });
  const replay = setup(queue, () => { calls++; return gate; });
  const first = replay(); await Promise.resolve();
  const second = replay(); queue.push(item('later', 'update', 'a')); release({});
  await Promise.all([first, second]);
  assert.deepEqual(queue.map(q => q.op_id), ['later']); assert.equal(calls, 1);
  await replay(); assert.equal(queue.length, 0); assert.equal(calls, 2);
});

for (const throws of [false, true]) test(`failed insert blocks only its entity, then retries in FIFO order (throws=${throws})`, async () => {
  const queue = [item('1','insert','a'), item('2','update','a'), item('3','delete','a'), item('4','insert','b'), item('5','update','a','exams')];
  const calls = []; let fail = true;
  const replay = setup(queue, async (t, op, id) => {
    calls.push([t,op,id].join(':'));
    if (fail && op === 'insert' && id === 'a') { if (throws) throw Error('offline'); return {error:{message:'offline'}}; }
    return {};
  });
  assert.deepEqual({...await replay()}, {sent:2, failed:1});
  assert.deepEqual(calls, ['tasks:insert:a','tasks:insert:b','exams:update:a']);
  assert.deepEqual(queue.map(q => [q.op_id,q.status]), [['1','failed'],['2','pending'],['3','pending']]);
  fail = false; calls.length = 0; await replay();
  assert.deepEqual(calls,['tasks:insert:a','tasks:update:a','tasks:delete:a']); assert.equal(queue.length,0);
});
