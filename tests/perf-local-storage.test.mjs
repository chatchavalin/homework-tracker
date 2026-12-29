import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('function safeReadArray'), html.indexOf('function exportLocalData'));

function harness(store) {
  const writes = [];
  const ctx = vm.createContext({
    console, currentLang: 'en', currentKid: 'ryuji',
    toast: () => {}, updateOfflineChip: () => {},
    document: { getElementById: () => null },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { writes.push([k, v.length]); store.set(k, v); },
      removeItem: k => { store.delete(k); }
    },
    STATE: {}
  });
  vm.runInContext(source, ctx);
  return { ctx, writes };
}

test('saveLocal writes each array once and drops the legacy duplicate keys', () => {
  const tasks = Array.from({ length: 300 }, (_, i) => ({
    id: 't' + i, kid_id: i % 2 ? 'miki' : 'ryuji', parsed_title: 'Homework item ' + i,
    original_text: 'Homework item ' + i, due_date: '2026-12-30', type: 'homework', is_done: false
  }));
  const store = new Map([
    ['ht_tasks_all', JSON.stringify(tasks)],
    ['ht_tasks', JSON.stringify(tasks)],          // legacy duplicate from older builds
    ['ht_exams_all', '[]'],
    ['ht_exams', '[]']
  ]);
  const { ctx, writes } = harness(store);
  ctx.STATE = { tasks: tasks.filter(t => t.kid_id === 'ryuji'), exams: [], topics: [] };
  vm.runInContext('saveLocal()', ctx);

  const taskWrites = writes.filter(([k]) => k === 'ht_tasks' || k === 'ht_tasks_all');
  assert.equal(taskWrites.length, 1, 'task list must be serialised once, not twice');
  assert.equal(taskWrites[0][0], 'ht_tasks_all');
  assert.ok(!store.has('ht_tasks'), 'legacy duplicate key removed after a successful write');
  assert.ok(!store.has('ht_exams'), 'legacy exams duplicate key removed');
  const total = writes.reduce((n, [, len]) => n + len, 0);
  assert.ok(total < JSON.stringify(tasks).length * 1.5, `wrote ${total} chars, expected about one copy`);
  // The authoritative data must be intact after the migration write.
  assert.equal(JSON.parse(store.get('ht_tasks_all')).length, 300);
});

test('a failed write keeps the legacy key so the old copy is not lost', () => {
  const tasks = [{ id: 'a', kid_id: 'ryuji', parsed_title: 'x', original_text: 'x', type: 'homework' }];
  const store = new Map([['ht_tasks', JSON.stringify(tasks)], ['ht_exams', '[]'], ['ht_exams_all', '[]']]);
  const { ctx } = harness(store);
  ctx.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  ctx.STATE = { tasks, exams: [], topics: [] };
  vm.runInContext('saveLocal()', ctx);
  assert.ok(store.has('ht_tasks'), 'legacy copy survives a failed write');
});
