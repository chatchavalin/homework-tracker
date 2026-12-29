import { resetWeekly } from './reset-weekly.js';
import { authorized, boundedQuery } from './_auth.js';

function getBangkokCalendar(now = new Date()) {
  const bangkok = new Date(now.getTime() + 7 * 3600 * 1000);
  return {
    year: bangkok.getUTCFullYear(),
    month: bangkok.getUTCMonth(),
    day: bangkok.getUTCDate(),
    dow: bangkok.getUTCDay(),
  };
}

function dueDateDayDiff(dueDate, today) {
  if (!dueDate) return null;
  const d = new Date(String(dueDate) + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return null;
  const diff = Math.round((d - today) / 86400000);
  return Object.is(diff, -0) ? 0 : diff;
}

function taskDayDiff(task, today) {
  if (!task) return null;
  return dueDateDayDiff(task.due_date, today);
}

// งานด่วน: high priority, overdue, due today, or (evening) due tomorrow
function isUrgentNotifyTask(task, today, isMorning) {
  if (!task || task.is_done) return false;
  if (task.priority === 'high') return true;
  const diff = taskDayDiff(task, today);
  if (diff === null) return false;
  if (diff < 0) return true;                 // overdue
  if (diff === 0) return true;               // due today
  if (!isMorning && diff === 1) return true; // evening plan includes tomorrow
  return false;
}

// งานค้าง within two weeks ahead (and overdue still counts as pending window)
function isPendingWithinTwoWeeks(task, today) {
  if (!task || task.is_done) return false;
  if (task.type !== 'homework' && task.type !== 'todo') return false;
  const diff = taskDayDiff(task, today);
  if (diff === null) return false; // undated listed separately as ต้องทำ
  return diff <= 14;
}

function buildKidNotifySection({ kidLabel, tasks, today, isMorning }) {
  const live = Array.isArray(tasks) ? tasks.filter(t => t && !t.is_done) : [];
  if (!live.length) return `\n\n${kidLabel}: ✅ ไม่มีงานค้าง`;

  const urgent = [];
  const dueSoonHw = [];
  const pendingWindow = [];
  const pendingHw = [];
  const todos = [];

  // Single pass: parse each task's due_date once and classify it.
  for (const t of live) {
    const diff = dueDateDayDiff(t.due_date, today);
    const isHomework = t.type === 'homework';
    const isTodo = t.type === 'todo';
    const isUrgent = t.priority === 'high'
      || (diff !== null && (diff <= 0 || (!isMorning && diff === 1)));
    const isDueSoon = isHomework && diff !== null && diff === (isMorning ? 0 : 1);
    const inWindow = (isHomework || isTodo) && diff !== null && diff <= 14;

    if (isDueSoon) dueSoonHw.push({ t, diff });
    else if (isUrgent) urgent.push({ t, diff });
    if (inWindow) {
      pendingWindow.push(t);
      // งานค้าง list: homework in 2-week window not already shown in ด่วน/ต้องส่ง
      if (isHomework && !isUrgent && !isDueSoon) pendingHw.push({ t, diff });
    }
    if (isTodo) todos.push({ t, diff });
  }

  const countLabel = pendingWindow.length;
  let s = `\n\n*${kidLabel}* — ค้าง ${countLabel} ชิ้น (ใน 2 สัปดาห์)`;

  // Always show งานด่วน when present (not else-if)
  if (urgent.length) {
    s += `\n⚡ งานด่วน:`;
    urgent.slice(0, 6).forEach(({ t }) => { s += `\n  • ${t.parsed_title || t.original_text}`; });
  }

  if (dueSoonHw.length) {
    s += isMorning ? `\n🔴 ต้องส่งวันนี้:` : `\n🔴 ต้องส่งพรุ่งนี้:`;
    dueSoonHw.slice(0, 5).forEach(({ t }) => { s += `\n  • ${t.parsed_title || t.original_text}`; });
  }

  if (pendingHw.length) {
    s += `\n📌 งานค้าง (≤14 วัน):`;
    pendingHw.slice(0, 8).forEach(({ t, diff }) => {
      const when = diff === null ? '' : diff < 0 ? ` (เกิน ${Math.abs(diff)} วัน)` : diff === 0 ? ' (วันนี้)' : ` (อีก ${diff} วัน)`;
      s += `\n  • ${t.parsed_title || t.original_text}${when}`;
    });
  }

  if (todos.length) {
    s += `\n📋 ต้องทำ:`;
    todos.slice(0, 5).forEach(({ t }) => { s += `\n  • ${t.parsed_title || t.original_text}`; });
  }

  if (!urgent.length && !dueSoonHw.length && !pendingHw.length && !todos.length) {
    s += `\n✅ ไม่มีงานใน 2 สัปดาห์นี้`;
  }
  return s;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  if (!authorized(req, process.env.CRON_SECRET || '')) return res.status(401).json({ success: false, error: 'Unauthorized' });
  const query = boundedQuery(req, { mode: 16 });
  if (!query) return res.status(413).json({ success: false, error: 'Input too large or malformed' });
  const SUPABASE_URL  = process.env.SUPABASE_URL;
  const SUPABASE_KEY  = process.env.SUPABASE_ANON_KEY;
  const BOT_TOKEN     = process.env.TELEGRAM_BOT_TOKEN;
  const CHAT_DAD      = process.env.TELEGRAM_CHAT_DAD;
  const CHAT_MUM      = process.env.TELEGRAM_CHAT_MUM;

  const envState = { supabaseUrl: !!SUPABASE_URL, supabaseKey: !!SUPABASE_KEY, bot: !!BOT_TOKEN, dad: !!CHAT_DAD, mum: !!CHAT_MUM };
  if (!SUPABASE_URL || !SUPABASE_KEY || !BOT_TOKEN) {
    return res.status(500).json({ success: false, sent: 0, skipped: true, reason: 'missing env vars', env: envState });
  }

  try {
    const now      = new Date();
    const utcHour   = now.getUTCHours();
    const bkkNow    = getBangkokCalendar(now);
    const today     = new Date(Date.UTC(bkkNow.year, bkkNow.month, bkkNow.day)); // Bangkok midnight for task/exam dates
    // 22:30 UTC = 05:30 Bangkok (morning), 14:00 UTC = 21:00 Bangkok (evening)
    // Explicit override via ?mode=morning|evening (used by GitHub Actions cron, immune to scheduling delay)
    const modeParam = query.mode;
    const isMorning = modeParam === 'morning' ? true
                  : modeParam === 'evening' ? false
                  : utcHour === 22;

    if (bkkNow.dow === 1 && isMorning) {
      await resetWeekly(SUPABASE_URL, SUPABASE_KEY, now);
    }

    // Fetch incomplete tasks from Supabase
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/tasks?is_done=eq.false&select=*&order=created_at.desc`,
      { headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }}
    );
    if (!r.ok) throw new Error('Task read failed');
    const tasks = await r.json();

    // Fetch exams for countdown
    const re = await fetch(
      `${SUPABASE_URL}/rest/v1/exams?select=*&order=exam_date.asc`,
      { headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }}
    );
    if (!re.ok) throw new Error('Exam read failed');
    const exams = await re.json();

    // Morning shows TODAY, evening shows TOMORROW
    const target   = new Date(today);
    if (!isMorning) target.setUTCDate(target.getUTCDate() + 1);
    const buddYear = target.getUTCFullYear() + 543;
    const dateStr  = `${target.getUTCDate()}/${target.getUTCMonth()+1}/${buddYear}`;
    const tDow     = target.getUTCDay();
    const DOW_TH   = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัส','ศุกร์','เสาร์'];

    // Uniform reminders
    let uniformMsg = '';
    const dayLabel = isMorning ? 'วันนี้' : 'พรุ่งนี้';
    if (tDow === 4) uniformMsg = `\n👘 ${dayLabel}ใส่ชุดลูกเสือ!`;
    if (tDow === 5) uniformMsg = `\n⚽ ${dayLabel}ใส่ชุดพลศึกษา!`;
    if (tDow === 1) uniformMsg = `\n👔 ${dayLabel}นำผ้ากันเปื้อนมาด้วย!`;

    // Split tasks per kid (legacy tasks without kid_id = Ryuji)
    const kidName = { ryuji: 'Ryuji 👦', miki: 'Miki 👧' };
    const byKid = {
      ryuji: tasks.filter(t => !t.kid_id || t.kid_id === 'ryuji'),
      miki:  tasks.filter(t => t.kid_id === 'miki'),
    };

    function kidSection(kidId) {
      return buildKidNotifySection({
        kidLabel: kidName[kidId],
        tasks: byKid[kidId],
        today,
        isMorning,
      });
    }

    // Exam countdown
    let examMsg = '';
    const upcoming = exams
      .filter(e => e.exam_date)
      .map(e => {
        const d = new Date(e.exam_date + 'T00:00:00');
        const diff = Math.round((d - today) / 86400000);
        return { ...e, diff };
      })
      .filter(e => e.diff >= 0)
      .sort((a,b) => a.diff - b.diff)[0];
    if (upcoming) {
      examMsg = `\n\n🎯 *${upcoming.name}* — อีก ${upcoming.diff} วัน!`;
    }

    // Compose message
    const greeting = isMorning ? '🌅 *สวัสดีตอนเช้า — สรุปการบ้านวันนี้*' : '🌙 *แผนสำหรับพรุ่งนี้*';
    let msg = `${greeting}\n`;
    msg += `วัน${DOW_TH[tDow]} ${dateStr}`;
    msg += uniformMsg;

    msg += kidSection('ryuji');
    msg += kidSection('miki');
    msg += examMsg;

    // Send to both parents via Telegram
    const chats = [...new Set([CHAT_DAD, CHAT_MUM].filter(Boolean))];
    if (!chats.length) return res.status(500).json({ success: false, sent: 0 });
    async function send(chatId) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: msg, parse_mode: 'Markdown' }),
          });
          const ack = await response.json();
          if (response.ok && ack.ok === true) return true;
          // Only an explicit transient rejection is safe to replay.
          if (attempt || ack.ok !== false) return false;
          if (ack.error_code === 429) {
            const delay = ack.parameters?.retry_after;
            if (!Number.isInteger(delay) || delay < 0 || delay > 3) return false;
            await new Promise(resolve => setTimeout(resolve, delay * 1000));
          } else if (!(ack.error_code >= 500 && ack.error_code < 600)) return false;
        } catch {
          // Missing acknowledgement: Telegram may already have delivered it.
          return false;
        }
      }
      return false;
    }
    const results = await Promise.all(chats.map(send));
    const sent = results.filter(Boolean).length;
    const success = sent === chats.length;
    return res.status(success ? 200 : 502).json({ success, sent, failed: chats.length - sent });
  } catch {
    return res.status(502).json({ success: false, sent: 0, error: 'Notification preparation failed' });
  }
}

export {
  getBangkokCalendar,
  taskDayDiff,
  isUrgentNotifyTask,
  isPendingWithinTwoWeeks,
  buildKidNotifySection,
};
