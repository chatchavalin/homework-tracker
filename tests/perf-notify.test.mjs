import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKidNotifySection } from '../api/notify.js';

const today = new Date(Date.UTC(2026, 6, 15)); // 2026-07-15

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

test('due-today homework is listed in the due-soon section, once', () => {
  const section = buildKidNotifySection({
    kidLabel: 'Ryuji 👦',
    today,
    isMorning: true,
    tasks: [
      { id: 'h1', type: 'homework', priority: 'med', due_date: '2026-07-15', parsed_title: 'Today worksheet' },
    ],
  });
  assert.match(section, /🔴 ต้องส่งวันนี้:/);
  assert.equal(countOccurrences(section, 'Today worksheet'), 1, section);
});

test('evening plan lists tomorrow homework in due-soon section, not overdue items', () => {
  const section = buildKidNotifySection({
    kidLabel: 'Ryuji 👦',
    today,
    isMorning: false,
    tasks: [
      { id: 'h1', type: 'homework', priority: 'med', due_date: '2026-07-14', parsed_title: 'Overdue worksheet' },
      { id: 'h2', type: 'homework', priority: 'med', due_date: '2026-07-16', parsed_title: 'Tomorrow worksheet' },
    ],
  });
  assert.match(section, /🔴 ต้องส่งพรุ่งนี้:/);
  assert.match(section, /🔴 ต้องส่งพรุ่งนี้:[\s\S]*Tomorrow worksheet/);
  assert.ok(!/🔴 ต้องส่งพรุ่งนี้:[\s\S]*Overdue worksheet/.test(section), section);
  assert.match(section, /⚡ งานด่วน:[\s\S]*Overdue worksheet/);
  assert.equal(countOccurrences(section, 'Overdue worksheet'), 1, section);
  assert.equal(countOccurrences(section, 'Tomorrow worksheet'), 1, section);
});

test('buildKidNotifySection reads each task due_date at most once (single pass)', () => {
  let reads = 0;
  const mk = (i, type, priority, due) => ({
    id: `t${i}`,
    type,
    priority,
    is_done: false,
    parsed_title: `Task ${i}`,
    get due_date() {
      reads++;
      return due;
    },
  });
  const tasks = [
    mk(1, 'homework', 'high', '2026-07-15'),
    mk(2, 'homework', 'med', '2026-07-14'),
    mk(3, 'homework', 'med', '2026-07-16'),
    mk(4, 'homework', 'low', '2026-07-25'),
    mk(5, 'todo', 'med', null),
  ];
  const section = buildKidNotifySection({ kidLabel: 'K', today, isMorning: true, tasks });
  assert.ok(section.length > 0);
  assert.ok(
    reads <= tasks.length,
    `expected single-pass due_date reads <= ${tasks.length}, got ${reads}`
  );
});
