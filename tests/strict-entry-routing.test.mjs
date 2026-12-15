import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extractFunction(name) {
  const marker = `function ${name}(`;
  const fnStart = source.indexOf(marker);
  assert.notEqual(fnStart, -1, `missing function ${name}`);
  const asyncStart = source.lastIndexOf('async ', fnStart);
  const start = asyncStart >= 0 && source.slice(asyncStart, fnStart).trim() === 'async' ? asyncStart : fnStart;
  const open = source.indexOf('{', fnStart);
  let depth = 0, quote = null, escaped = false, lineComment = false, blockComment = false;
  for (let i = open; i < source.length; i++) {
    const ch = source[i], next = source[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i++; } continue; }
    if (quote) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === quote) quote = null; continue; }
    if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`could not parse function ${name}`);
}
function node(value = '') {
  const active = new Set();
  return {
    value, disabled: false, title: '', style: {}, textContent: '',
    classList: {
      toggle(name, enabled) { enabled ? active.add(name) : active.delete(name); },
      add(name) { active.add(name); }, remove(name) { active.delete(name); },
      contains(name) { return active.has(name); }
    },
    focus() {}
  };
}
function setup() {
  const elements = new Map();
  const document = { getElementById(id) { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); } };
  const mutations = [];
  const context = vm.createContext({
    document, navigator: { vibrate() {} },
    STATE: { tasks: [], exams: [], topics: [] }, USE_LOCAL: true,
    manualRepeat: false, manualType: 'exam', fabType: 'exam', fabQDateVal: null, fabSubject: 'Other',
    currentKid: 'ryuji', editingTaskId: null, editSubj: 'Other', editType: 'exam',
    uid: (() => { let n = 0; return () => `test-${++n}`; })(),
    detectWeeklyDow: () => null, looksWeekly: () => false,
    calcPriority: () => 1, renderAll() {}, saveLocal() {}, attachSwipeListeners() {},
    queueMutation(...args) { mutations.push(args); return { persisted: true }; }, toast() {}, setQDate() {}, closeFab() {}, closeEditSheetDirect() {}
  });
  const names = [
    'looksLikeExam', 'routeTaskType', 'isNonTaskRecordType', 'effType',
    'syncManualTypeFromTitle', 'setType', 'addManual',
    'syncFabTypeFromTitle', 'setFabType', 'fabAddTask',
    'setEditType', 'syncEditTypeFromTitle', 'saveEdit'
  ];
  vm.runInContext(`${names.map(extractFunction).join('\n')}\nthis.__api = { ${names.map(name => `${name}: ${name}`).join(', ')} };`, context);
  return { context, api: context.__api, elements, mutations };
}

test('manual entry derives category from title and cannot override the examination-only rule', async () => {
  const { context, api, elements } = setup();
  elements.set('f-title', node('Math quiz'));
  elements.set('f-due', node(''));
  api.syncManualTypeFromTitle('Math quiz');
  assert.equal(elements.get('type-exam').disabled, true);
  api.setType('exam');
  assert.equal(context.manualType, 'homework');
  await api.addManual();
  assert.equal(context.STATE.tasks[0].type, 'homework');

  elements.get('f-title').value = 'TDET EXAMINATION';
  api.syncManualTypeFromTitle(elements.get('f-title').value);
  assert.equal(elements.get('type-hw').disabled, true);
  assert.equal(elements.get('type-exam').disabled, false);
  await api.addManual();
  assert.equal(context.STATE.tasks[0].type, 'exam');
});

test('quick-add entry derives category from title and cannot override the examination-only rule', async () => {
  const { context, api, elements } = setup();
  elements.set('fab-title-inp', node('weekly quiz'));
  api.syncFabTypeFromTitle('weekly quiz');
  assert.equal(elements.get('fab-type-exam').disabled, true);
  api.setFabType('exam');
  assert.equal(context.fabType, 'homework');
  await api.fabAddTask();
  assert.equal(context.STATE.tasks[0].type, 'homework');

  elements.get('fab-title-inp').value = 'Science examination';
  api.syncFabTypeFromTitle(elements.get('fab-title-inp').value);
  assert.equal(elements.get('fab-type-hw').disabled, true);
  await api.fabAddTask();
  assert.equal(context.STATE.tasks[0].type, 'exam');
});

test('editing a legacy exam without the exact word becomes homework; exact-marker edits remain exams', async () => {
  const { context, api, elements } = setup();
  const task = { id: 'edit-1', type: 'exam', original_text: 'Old exam', parsed_title: 'Old exam', subject: 'Math', due_date: null, points: null };
  context.STATE.tasks.push(task);
  context.editingTaskId = task.id;
  elements.set('edit-title', node('Math quiz'));
  elements.set('edit-due', node(''));
  api.syncEditTypeFromTitle('Math quiz');
  assert.equal(context.editType, 'homework');
  assert.equal(elements.get('edit-type-exam').disabled, true);
  api.setEditType('exam');
  assert.equal(context.editType, 'homework');
  await api.saveEdit();
  assert.equal(task.type, 'homework');

  elements.get('edit-title').value = 'TDET examination';
  api.syncEditTypeFromTitle(elements.get('edit-title').value);
  assert.equal(context.editType, 'exam');
  await api.saveEdit();
  assert.equal(task.type, 'exam');
});

test('all manual/edit title inputs are wired to live category routing', () => {
  assert.match(source, /id="f-title"[^>]*oninput="syncManualTypeFromTitle\(this\.value\)"/);
  assert.match(source, /id="edit-title"[^>]*oninput="syncEditTypeFromTitle\(this\.value\)"/);
  assert.match(source, /id="fab-title-inp"[^>]*oninput="syncFabTypeFromTitle\(this\.value\)"/);
});
