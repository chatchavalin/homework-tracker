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
const names = ['isExamWithinHistoryWindow', 'renderExams', 'looksLikeExam', 'routeTaskType', 'isNonTaskRecordType', 'effType', 'getAssessmentPopupItems'];
const context = vm.createContext({});
vm.runInContext(`${names.map(extractFunction).join('\n')}\nthis.__api = { ${names.map(name => `${name}: ${name}`).join(', ')} };`, context);
const { getAssessmentPopupItems, isExamWithinHistoryWindow } = context.__api;

test('exam history keeps the exact seven-day boundary, hides older entries, and fails closed on invalid dates', () => {
  const today = '2026-11-29';
  assert.equal(isExamWithinHistoryWindow('2026-11-22', today), true);
  assert.equal(isExamWithinHistoryWindow('2026-11-21', today), false);
  assert.equal(isExamWithinHistoryWindow('2026-11-30', today), true);
  assert.equal(isExamWithinHistoryWindow(null, today), true);
  assert.equal(isExamWithinHistoryWindow('not-a-date', today), false);
});

test('exam list hides records older than seven local calendar days but keeps the inclusive cutoff', () => {
  const iso = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const today = new Date();
  const eightDaysAgo = new Date(today); eightDaysAgo.setDate(eightDaysAgo.getDate() - 8);
  const sevenDaysAgo = new Date(today); sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const list = { innerHTML: '' };
  context.document = { getElementById: () => list };
  context.STATE = {
    exams: [
      { id: 'old', name: 'Older than cutoff', exam_date: iso(eightDaysAgo) },
      { id: 'boundary', name: 'At cutoff', exam_date: iso(sevenDaysAgo) }
    ],
    topics: []
  };
  context.t = () => ({ noExam: 'None', addExam: 'Add', daysOver: 'past', daysAgo: 'days', examToday: 'today', daysLeft: 'left', studiedOf: 'Done', topics: 'topics', topicPh: 'topic' });
  context.parseD = value => new Date(`${value}T12:00:00`);
  context.diffD = () => -7;
  context.escHtml = value => String(value);
  context.__api.renderExams();
  assert.equal(list.innerHTML.includes('Older than cutoff'), false);
  assert.equal(list.innerHTML.includes('At cutoff'), true);
});

test('exam cards order today, nearest upcoming, recent past, then undated without changing source order', () => {
  class FrozenDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-11-29T09:00:00'])); }
  }
  const exams = [
    { id: 'past-old', name: 'Past old', exam_date: '2026-11-24' },
    { id: 'future-far', name: 'Future far', exam_date: '2026-12-03' },
    { id: 'undated', name: 'No date', exam_date: null },
    { id: 'past-near', name: 'Past near', exam_date: '2026-11-28' },
    { id: 'future-near', name: 'Future near', exam_date: '2026-11-30' },
    { id: 'today', name: 'Today', exam_date: '2026-11-29' },
    { id: 'today-tie', name: 'Today tie', exam_date: '2026-11-29' },
  ];
  const originalOrder = exams.map(exam => exam.id);
  const list = { innerHTML: '' };
  context.Date = FrozenDate;
  context.document = { getElementById: () => list };
  context.STATE = { exams, topics: [] };
  context.t = () => ({ noExam: 'None', addExam: 'Add', daysOver: 'past', daysAgo: 'days', examToday: 'today', daysLeft: 'left', studiedOf: 'Done', topics: 'topics', topicPh: 'topic' });
  context.parseD = value => new Date(`${value}T12:00:00`);
  context.diffD = () => 0;
  context.escHtml = value => String(value);
  context.__api.renderExams();
  assert.deepEqual(Array.from(list.innerHTML.matchAll(/id="ex-([^"]+)"/g), match => match[1]),
    ['today', 'today-tie', 'future-near', 'future-far', 'past-near', 'past-old', 'undated']);
  assert.deepEqual(exams.map(exam => exam.id), originalOrder);
});

test('assessment popup includes only upcoming dedicated exams and exact-marker legacy exam tasks', () => {
  const today = '2026-07-14';
  const items = getAssessmentPopupItems([
    { id: 'old', name: 'Old exam', exam_date: '2026-07-06' },
    { id: 'past', name: 'Recent past exam', exam_date: '2026-07-13' },
    { id: 'dedicated', name: 'English quiz', exam_date: '2026-07-16' },
    { id: 'future', name: 'Science examination', exam_date: '2026-07-21' }
  ], [
    { id: 'task-exam', type: 'exam', original_text: 'TDET examination', parsed_title: 'TDET', due_date: '2026-07-20' },
    { id: 'legacy', type: 'exam', original_text: 'Math exam', parsed_title: 'Math exam', due_date: '2026-07-18' },
    { id: 'quiz', type: 'todo', original_text: 'English quiz', parsed_title: 'English quiz', due_date: '2026-07-17' },
    { id: 'done', type: 'exam', original_text: 'Done examination', parsed_title: 'Done examination', due_date: '2026-07-18', is_done: true }
  ], today);
  assert.deepEqual(Array.from(items, item => item.id), ['dedicated', 'task-exam', 'future']);
  assert.deepEqual(Array.from(items, item => item.days), [2, 6, 7]);
});
