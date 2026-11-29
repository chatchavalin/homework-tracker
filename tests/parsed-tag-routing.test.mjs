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
  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i++; } continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`could not parse function ${name}`);
}

function loadFunctions(names) {
  const context = vm.createContext({});
  const apiEntries = names.map(name => `${name}: ${name}`).join(', ');
  vm.runInContext(`${names.map(extractFunction).join('\n')}\nthis.__api = { ${apiEntries} };`, context);
  return context.__api;
}

const api = loadFunctions([
  'looksLikeExam', 'routeTaskType', 'isNonTaskRecordType', 'effType',
  'routeParsedTaskTag', 'splitParsedItemsForSave'
]);

test('only the exact standalone English word examination routes a task to exams', () => {
  for (const text of ['TDET examination', 'EXAMINATION practice', 'science examination']) {
    assert.equal(api.routeTaskType(text), 'exam', text);
  }
  for (const text of ['science exam', 'weekly quiz', 'unit test', 'สอบปลายภาค', 'examinations', 'preexamination']) {
    assert.equal(api.routeTaskType(text), 'homework', text);
  }
});

test('parsed task tags ignore model-suggested exam/todo/quiz labels and use source/title text only', () => {
  const items = [
    { record_type: 'task', parsed_tag: 'exam', original_text: 'Math exam', parsed_title: 'Math exam' },
    { record_type: 'task', parsed_tag: 'quiz', original_text: 'English quiz', parsed_title: 'English quiz' },
    { record_type: 'task', parsed_tag: 'todo', original_text: 'TDET examination', parsed_title: 'TDET practice' },
    { record_type: 'task', parsed_tag: 'homework', original_text: 'Science test', parsed_title: 'Science examination' },
    { record_type: 'event', parsed_tag: 'exam', parsed_title: 'exam event' },
    { record_type: 'info', parsed_tag: 'exam', parsed_title: 'examination notes' }
  ];
  const result = api.splitParsedItemsForSave(items);
  assert.deepEqual(Array.from(result.examItems, item => item.parsed_title), ['TDET practice', 'Science examination']);
  assert.deepEqual(Array.from(result.taskItems, item => item.parsed_title), ['Math exam', 'English quiz']);
  assert.deepEqual(items.slice(0, 4).map(item => item.parsed_tag), ['homework', 'homework', 'exam', 'exam']);
  assert.equal(result.taskItems.some(item => item.record_type === 'event' || item.record_type === 'info'), false);
});

test('legacy stored exam tags without examination display as homework, while notes/events remain distinct', () => {
  assert.equal(api.effType({ type: 'exam', original_text: 'Math exam', parsed_title: 'Math exam' }), 'homework');
  assert.equal(api.effType({ type: 'todo', original_text: 'English quiz', parsed_title: 'English quiz' }), 'homework');
  assert.equal(api.effType({ type: 'homework', original_text: 'Source examination', parsed_title: 'Practice' }), 'exam');
  assert.equal(api.effType({ type: 'note', original_text: 'examination notes', parsed_title: 'examination notes' }), 'note');
  assert.equal(api.effType({ type: 'event', original_text: 'examination event', parsed_title: 'examination event' }), 'event');
});
