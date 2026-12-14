import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const slice = (start, end) => {
  const from = html.indexOf(start);
  if (from < 0) throw new Error(`missing source anchor: ${start}`);
  const to = html.indexOf(end, from);
  if (to < 0) throw new Error(`missing source anchor: ${end}`);
  return html.slice(from, to);
};

// setupRealtime() ends at the next section banner; drop the dangling comment opener.
const realtimeSource = (() => {
  const start = html.indexOf('function setupRealtime');
  const end = html.indexOf('DATE HELPERS', start);
  if (start < 0 || end < 0) throw new Error('missing setupRealtime source');
  const body = html.slice(start, end);
  return body.slice(0, body.lastIndexOf('/*'));
})();

/* ── markup accessibility ───────────────────────────────────────────── */

test('dashboard stat shortcuts are native, keyboard-operable buttons', () => {
  const strip = html.slice(html.indexOf('<div class="stats-strip">'), html.indexOf('<div class="sync-bar"'));
  const pills = [...strip.matchAll(/<button[^>]*class="stat-pill[^"]*"[^>]*>/g)];
  assert.equal(pills.length, 4, 'four stat shortcuts expected');
  assert.equal((strip.match(/statPillClick\(/g) || []).length, 4);
  assert.ok(!/<div class="stat-pill/.test(strip), 'no click-only stat divs remain');
  assert.ok(pills.every(p => /type="button"/.test(p[0])), 'explicit button type avoids form submits');
  assert.ok(html.includes('.stat-pill:focus-visible'), 'visible focus ring defined');
});

test('visible form labels are programmatically associated with their controls', () => {
  const pairs = [
    ['f-title', 'ชื่องาน'],
    ['f-due', 'วันส่ง'],
    ['exam-name-inp', 'ชื่อการสอบ'],
    ['exam-date-inp', 'วันสอบ'],
    ['ev-name', 'ชื่อ'],
    ['ev-start', 'วันเริ่ม'],
    ['ev-end', 'วันสิ้นสุด'],
    ['assessment-edit-name', 'ชื่อการสอบ / Quiz'],
    ['assessment-edit-date', 'วันสอบ']
  ];
  for (const [id, text] of pairs) {
    const re = new RegExp(`<label[^>]*for="${id}"[^>]*>${text.replace(/[/]/g, '\\/')}</label>`);
    assert.ok(re.test(html), `label for ${id} missing`);
    assert.ok(new RegExp(`id="${id}"`).test(html), `control ${id} missing`);
  }
  const quickNote = html.slice(html.indexOf('id="quick-note-input"'), html.indexOf('</textarea>', html.indexOf('id="quick-note-input"')));
  assert.match(quickNote, /aria-label="[^"]+"/, 'quick-note field needs a persistent accessible name');
});

/* ── durable offline queue ──────────────────────────────────────────── */

function durabilityHarness(storageFails) {
  const queue = [];
  const toasts = [];
  const detail = { textContent: '', className: '' };
  const store = new Map();
  const ctx = vm.createContext({
    console,
    currentLang: 'en',
    currentKid: 'ryuji',
    toast: msg => toasts.push(msg),
    updateOfflineChip: () => {},
    renderAll: () => {},
    uid: (() => { let n = 0; return () => `id-${++n}`; })(),
    document: { getElementById: id => (id === 'sync-detail' ? detail : null) },
    localStorage: {
      setItem(key, value) { if (storageFails) throw new Error('QuotaExceededError'); store.set(key, value); },
      getItem: key => (store.has(key) ? store.get(key) : null)
    }
  });
  const source = slice('function safeReadArray', 'let pendingReplay');
  const api = vm.runInContext(`${source}\n({ queueMutation, updateSyncStatusUI, savePendingMutations, writeFailed: () => storageWriteFailed })`, ctx);
  return { api, queue, toasts, detail, store };
}

test('a storage failure is never reported as a saved or queued change', () => {
  const h = durabilityHarness(true);
  const item = h.api.queueMutation('tasks', 'update', { is_done: true }, 'task-1', null);
  assert.equal(item.persisted, false, 'queueMutation must surface the failed persistence');
  assert.ok(h.toasts.some(m => /NOT saved|บันทึกไม่สำเร็จ/.test(m)), 'persistent warning expected');
  assert.match(h.detail.textContent, /NOT saved|บันทึกไม่สำเร็จ/);
  assert.equal(h.detail.className, 'sync-detail failed', 'status must not read as saved');
});

test('a healthy storage write still reports the change as queued', () => {
  const h = durabilityHarness(false);
  const item = h.api.queueMutation('tasks', 'update', { is_done: true }, 'task-1', null);
  assert.equal(item.persisted, true);
  const saved = JSON.parse(h.store.get('ht_pending_mutations'));
  assert.equal(saved.length, 1, 'the mutation must actually reach storage');
  assert.equal(saved[0].entity_id, 'task-1');
  assert.doesNotMatch(h.detail.textContent, /NOT saved|บันทึกไม่สำเร็จ/);
});

/* ── coalesced realtime refreshes ───────────────────────────────────── */

function realtimeHarness() {
  const reads = [];
  const handlers = {};
  const timers = new Map();
  let nextTimerId = 1;
  const ctx = vm.createContext({
    console,
    currentKid: 'ryuji',
    STATE: { allTasks: [], exams: [], topics: [] },
    applyPendingOverlay: () => {},
    saveLocal: () => {},
    renderAll: () => {},
    renderExams: () => {},
    setTimeout: fn => { const id = nextTimerId++; timers.set(id, fn); return id; },
    clearTimeout: id => { timers.delete(id); },
    sb: {
      channel: () => ({ on(_event, config, cb) { handlers[config.table] = cb; return this; }, subscribe() { return this; } }),
      from: table => ({ select: () => ({ order: async () => { reads.push(table); await Promise.resolve(); return { data: [], error: null }; } }) })
    }
  });
  const api = vm.runInContext(`${realtimeSource}\n({ setupRealtime })`, ctx);
  api.flush = () => { const due = [...timers.values()]; timers.clear(); due.forEach(fn => fn()); return due.length; };
  api.setupRealtime();
  return { handlers, reads, api };
}

test('a burst of realtime events causes one bounded read per table', async () => {
  const h = realtimeHarness();
  for (let i = 0; i < 8; i++) h.handlers.tasks();
  h.handlers.exams();
  const fired = h.api.flush();
  assert.equal(fired, 2, 'debounce should leave one pending refresh per table');
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(h.reads, ['tasks', 'exams'], 'one read per table for the whole burst');
});

test('a stale refresh response is discarded instead of overwriting newer state', async () => {
  const timers = new Map();
  let nextTimerId = 1;
  const renders = [];
  let call = 0;
  const handlers = {};
  const STATE = { allTasks: [], exams: [], topics: [] };
  const ctx = vm.createContext({
    console, currentKid: 'ryuji',
    STATE,
    applyPendingOverlay: () => {}, saveLocal: () => {},
    renderAll() { renders.push([...STATE.allTasks]); },
    renderExams: () => {},
    setTimeout: fn => { const id = nextTimerId++; timers.set(id, fn); return id; },
    clearTimeout: id => { timers.delete(id); },
    sb: {
      channel: () => ({ on(_e, config, cb) { handlers[config.table] = cb; return this; }, subscribe() {} }),
      from: () => ({ select: () => ({ order: async () => {
        const mine = call++;
        const [data, delay] = mine === 0 ? [['old'], 30] : [['new'], 1];
        await new Promise(r => setTimeout(r, delay));
        return { data, error: null };
      } }) })
    }
  });
  vm.runInContext(`${realtimeSource}\nsetupRealtime()`, ctx);
  handlers.tasks();
  const first = [...timers.values()][0];
  handlers.tasks();
  const second = [...timers.values()][0];
  timers.clear();
  first(); second();                 // overlapping: the slower first response is stale
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(STATE.allTasks, ['new'], 'newest response wins');
  assert.deepEqual(renders, [['new']], 'the stale response must not render');
});
