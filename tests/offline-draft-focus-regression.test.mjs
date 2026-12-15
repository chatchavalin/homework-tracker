import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const between = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
function functionSource(name) {
  const start = html.indexOf(`function ${name}(`);
  const open = html.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < html.length; i++) {
    if (html[i] === '{') depth++;
    if (html[i] === '}' && --depth === 0) return html.slice(html.startsWith('async ', start - 6) ? start - 6 : start, i + 1);
  }
  throw new Error(`missing function ${name}`);
}

function offlineHarness(throws) {
  const store = new Map();
  const messages = [];
  const detail = { textContent: '', className: '' };
  const context = vm.createContext({
    localStorage: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => { if (throws) throw Error('quota exceeded'); store.set(key, value); }
    },
    document: { getElementById: id => id === 'sync-detail' ? detail : null },
    currentLang: 'en', currentKid: 'ryuji', USE_LOCAL: true, STATE: {},
    uid: () => 'mutation-1', toast: message => messages.push(message),
    updateOfflineChip() {}, renderAll() {},
    Date, JSON, console: { warn() {}, error() {} }
  });
  vm.runInContext(between('function safeReadArray(', 'let pendingReplay = null;'), context);
  return { api: vm.runInContext('({ queueMutation, getPendingMutations })', context), store, messages, detail };
}

test('failed offline edit remains visible as unsaved and healthy edit is durably queued', () => {
  const failed = offlineHarness(true);
  const lost = failed.api.queueMutation('tasks', 'update', { parsed_title: 'Revised maths' }, 'task-1');
  assert.equal(lost.persisted, false);
  assert.match(failed.detail.textContent, /NOT saved/i);
  assert.match(failed.detail.className, /failed/);
  assert.ok(failed.messages.some(message => /NOT saved/i.test(message)), 'persistent unsaved warning is shown');
  assert.equal(failed.api.getPendingMutations().length, 0, 'failed storage write must not claim durable recovery');

  const healthy = offlineHarness(false);
  const saved = healthy.api.queueMutation('tasks', 'update', { parsed_title: 'Revised maths' }, 'task-1');
  assert.equal(saved.persisted, true);
  assert.equal(JSON.parse(healthy.store.get('ht_pending_mutations'))[0].payload.parsed_title, 'Revised maths');
  assert.match(healthy.detail.textContent, /waiting to sync/i);
});

test('saveEdit retains the typed draft and leaves editor open when its offline queue write fails', async () => {
  const failed = offlineHarness(true);
  const task = { id: 'task-1', parsed_title: 'Old title', original_text: 'Old title', subject: 'Math', due_date: '', type: 'homework', points: 1 };
  const classes = new Set(['open']);
  const title = { value: 'Edited title' }, due = { value: '' };
  const overlay = { classList: { remove: name => classes.delete(name) } };
  const context = vm.createContext({
    STATE: { tasks: [task] }, USE_LOCAL: true, editingTaskId: 'task-1', editSubj: 'Math', currentLang: 'en',
    document: { getElementById: id => ({ 'edit-title': title, 'edit-due': due, 'edit-overlay': overlay }[id] || null) },
    renderAll() {}, attachSwipeListeners() {}, saveLocal() {}, queueMutation: failed.api.queueMutation,
    toast: message => failed.messages.push(message), calcPriority: () => 'normal', routeTaskType: () => 'homework',
    isNonTaskRecordType: () => false, navigator: {},
    closeEditSheetDirect() { classes.delete('open'); },
    ...Object.fromEntries(['queueMutation','renderAll','attachSwipeListeners','saveLocal'].map(k => [k, failed.api[k] || (() => {})]))
  });
  const saveEdit = vm.runInContext(`(${functionSource('saveEdit')})`, context);
  await saveEdit();
  assert.equal(classes.has('open'), true, 'editor stays open for recovery');
  assert.equal(title.value, 'Edited title', 'typed draft remains in the editor');
  assert.equal(task.parsed_title, 'Old title', 'failed edit is not left applied optimistically');
  assert.match(failed.detail.textContent, /NOT saved/i);
});

test('Escape from an open task menu closes it and restores focus to its menu button', () => {
  let focused = false;
  const button = { setAttribute(_name, value) { this.expanded = value; }, focus() { focused = true; } };
  const menu = { classList: { remove() {} }, style: {}, parentElement: null };
  const actions = { dataset: { taskId: 'task-1' }, classList: { remove() {} }, querySelector: () => button, appendChild() {} };
  const doc = {
    querySelectorAll: () => [actions],
    querySelector: () => menu,
    body: {},
    addEventListener(type, handler) { if (type === 'keydown') this.keydown = handler; }
  };
  const context = vm.createContext({ document: doc, window: { addEventListener() {} }, closeTaskMenus() { button.expanded = 'false'; } });
  vm.runInContext(between("document.addEventListener('keydown', event => {", "window.addEventListener('resize'"), context);
  doc.keydown({ key: 'Escape' });
  assert.equal(focused, true, 'Escape returns focus to the triggering task-menu button');
  assert.equal(button.expanded, 'false');
});

test('Escape closes the edit dialog and restores focus to its invoking control', () => {
  const opener = { isConnected: true, focusCount: 0, focus() { this.focusCount++; } };
  const title = { focus() { active = this; } };
  let active = opener;
  const classes = new Set(['open']);
  const overlay = {
    id: 'edit-overlay', classList: { add: x => classes.add(x), remove: x => classes.delete(x) },
    querySelector: () => title,
    querySelectorAll: () => []
  };
  const context = vm.createContext({
    document: {
      activeElement: opener,
      querySelector: selector => selector === '#edit-overlay.open' && classes.has('open') ? overlay : null,
      getElementById: id => id === 'edit-overlay' ? overlay : null,
      addEventListener() {}
    },
    editingTaskId: 'task-1',
    event: null
  });
  vm.runInContext(between('const dialogOpeners = new Map();', 'function askConfirm(') + '\n' +
    between('function closeEditSheetDirect()', 'function setEditSubj('), context);
  // Invoke with the real key handler and the same open-dialog setup path.
  vm.runInContext("focusDialog(document.getElementById('edit-overlay'), '#edit-title')", context);
  const event = { key: 'Escape', preventDefault() { this.prevented = true; } };
  context.event = event;
  vm.runInContext('handleDialogKey(event)', context);
  assert.equal(classes.has('open'), false, 'Escape closes the editor');
  assert.equal(opener.focusCount, 1, 'focus returns to the control that opened the editor');
  assert.equal(event.prevented, true);
});
