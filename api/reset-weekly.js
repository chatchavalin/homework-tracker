// Weekly reset for recurring tasks.
// Run once a week (Monday early AM Bangkok) via GitHub Actions.
// For every task with repeat='weekly': flip is_done back to false so it reappears,
// and (if a weekday is set) advance due_date to that weekday's next occurrence.
// CRON_SECRET is required; callers send Authorization: Bearer <secret>.
import { authorized } from './_auth.js';

export default async function handler(req, res) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY;
  const CRON_SECRET  = process.env.CRON_SECRET || '';

  if (!authorized(req, CRON_SECRET)) return res.status(401).json({ ok: false, reason: 'Unauthorized' });
  if (req.method !== 'GET') return res.status(405).json({ ok: false, reason: 'Method not allowed' });

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(500).json({ ok: false, reason: 'missing supabase env' });
  }

  try {
    const result = await resetWeekly(SUPABASE_URL, SUPABASE_KEY);
    return res.status(200).json({ ok: true, ...result, errors: [] });
  } catch {
    return res.status(502).json({ ok: false, error: 'Weekly reset failed' });
  }
}

export async function resetWeekly(url, key, now = new Date()) {
  const headers = {
    apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
    Prefer: 'return=representation',
  };
  const offset = 7 * 3600000;
  const bkk = new Date(now.getTime() + offset);
  const monday = Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth(),
    bkk.getUTCDate() - (bkk.getUTCDay() + 6) % 7);
  const cutoff = new Date(monday - offset).toISOString();
  const base = `${url}/rest/v1/tasks?repeat=eq.weekly`;
  const response = await fetch(`${base}&select=id,repeat_dow,done_at`, { headers });
  if (!response.ok) throw new Error('Weekly read failed');
  const tasks = await response.json();
  if (!Array.isArray(tasks)) throw new Error('Invalid weekly rows');

  let reset = 0;
  for (const task of tasks) {
    if (task.id == null) throw new Error('Missing weekly id');
    if (task.done_at != null && !(Date.parse(task.done_at) < monday - offset)) continue;
    const patch = { is_done: false, done_at: null };
    if (Number.isInteger(task.repeat_dow)) {
      const delta = (task.repeat_dow + 6) % 7;
      patch.due_date = new Date(monday + delta * 86400000).toISOString().slice(0, 10);
    }
    // Recheck at write time: a completion may have arrived since SELECT.
    const guard = `or=(done_at.is.null,done_at.lt.${cutoff})`;
    const updated = await fetch(`${base}&id=eq.${encodeURIComponent(task.id)}&${guard}&select=id`, {
      method: 'PATCH', headers, body: JSON.stringify(patch),
    });
    if (!updated.ok) throw new Error('Weekly update failed');
    const rows = await updated.json();
    if (!Array.isArray(rows)) throw new Error('Invalid update response');
    reset += rows.length;
  }
  return { weekly: tasks.length, reset };
}
