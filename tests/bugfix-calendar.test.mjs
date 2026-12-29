import test from 'node:test';
import assert from 'node:assert/strict';
import { parseICSDate } from '../api/classroom-sync.js';

test('TZID wall time is converted from its declared zone before selecting Bangkok date', () => {
  // 18:00 in New York on Dec 14 is 23:00Z / 06:00 in Bangkok on Dec 15.
  const due = parseICSDate('20261214T180000', false, 'America/New_York');
  assert.equal(due.toISOString().slice(0, 10), '2026-12-15');
});
