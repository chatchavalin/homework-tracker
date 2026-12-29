import assert from 'node:assert/strict';
import { buildKidNotifySection } from '../api/notify.js';

const today = new Date(Date.UTC(2026, 6, 15));
const section = buildKidNotifySection({
  kidLabel: 'Ryuji 👦',
  today,
  isMorning: true,
  tasks: [
    {
      id: 'urgent-today',
      type: 'homework',
      priority: 'high',
      due_date: '2026-07-15',
      parsed_title: 'Math worksheet',
    },
  ],
});

// A due-today homework item should be listed once, not in both urgent and due-today lists.
assert.equal(section.split('Math worksheet').length - 1, 1, section);
