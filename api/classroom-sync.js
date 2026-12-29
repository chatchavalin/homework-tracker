// Sync Google Classroom assignments (via the parents' private iCal feed) into Supabase.
// The feed URL is configuration, never source: set CLASSROOM_ICS_URL in Vercel.
// Callers must present CLASSROOM_INTAKE_SECRET (?key=... or x-intake-secret) when it is set;
// when it is not set the endpoint refuses to run rather than exposing the feed publicly.
import { authorized, boundedQuery } from './_auth.js';

const KID_ID = 'miki';

export default async function handler(req, res) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY;
  const ICS_URL = process.env.CLASSROOM_ICS_URL;
  const SECRET = process.env.CLASSROOM_INTAKE_SECRET || '';

  if (!SUPABASE_URL || !SUPABASE_KEY || !ICS_URL) {
    return res.status(503).json({ ok: false, error: 'Classroom sync is not configured' });
  }

  if (!authorized(req, SECRET)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  const q = boundedQuery(req, { debug: 8 });
  if (!q) return res.status(413).json({ ok: false, error: 'Input too large or malformed' });

  const debug = !!q.debug;

  try {
    // 1. Fetch the private iCal feed
    const icsRes = await fetch(ICS_URL);
    if (!icsRes.ok) {
      return res.status(502).json({ ok: false, error: `iCal fetch failed: HTTP ${icsRes.status}` });
    }
    const ics = await icsRes.text();
    if (ics.length > 1_000_000) return res.status(413).json({ ok: false, error: 'iCal feed too large' });

    // 2. Parse VEVENTs
    const allEvents = parseICSAll(ics);
    const events = allEvents.filter(e => e.summary && e.due);

    // DEBUG MODE: aggregate counts only — never assignment titles or dates
    if (debug) {
      return res.status(200).json({
        ok: true,
        mode: 'debug',
        feedBytes: ics.length,
        totalVEVENTs: (ics.match(/BEGIN:VEVENT/g) || []).length,
        parsedWithDates: events.length,
        undated: allEvents.length - events.length,
        relevantRecentOrFuture: events.filter(e => e.due >= cutoffDate()).length
      });
    }

    // 3. Keep only future or recent events (last 7 days onward)
    const cutoff = cutoffDate();
    const relevant = events.filter(e => e.due >= cutoff);

    if (!relevant.length) {
      return res.status(200).json({ ok: true, imported: 0, updated: 0, skipped: 0 });
    }

    // 4. Existing classroom-imported tasks, keyed by their stable per-event id
    const existRes = await fetch(
      `${SUPABASE_URL}/rest/v1/tasks?source=eq.classroom&kid_id=eq.${KID_ID}&select=id,kid_id,original_text,due_date,parsed_title`,
      { headers: authHeaders(SUPABASE_KEY) }
    );
    if (!existRes.ok) {
      // Fail closed: without a reliable duplicate check an insert could duplicate work.
      return res.status(503).json({ ok: false, error: 'Duplicate check failed' });
    }
    const existing = await existRes.json();
    if (!Array.isArray(existing)) {
      return res.status(503).json({ ok: false, error: 'Duplicate check failed' });
    }
    const existingById = new Map(existing.map(t => [String(t.id), t]));
    // Old imports have random gc IDs and no UID. Match only the full original
    // title, never a truncated display title, and only one-to-one across the feed.
    const legacy = existing.filter(t => typeof t.id === 'string' && /^gc(?!u)/.test(t.id) && typeof t.original_text === 'string');
    const unknownByTitle = new Map();
    for (const ev of relevant) {
      const id = idForUid(ev.uid || `${ev.summary}|${toDateString(ev.due)}`);
      if (!unknownByTitle.has(ev.summary)) unknownByTitle.set(ev.summary, new Set());
      unknownByTitle.get(ev.summary).add(id);
    }
    for (const [title, ids] of unknownByTitle) {
      const matches = legacy.filter(t => t.original_text === title);
      if (matches.length && (matches.length !== 1 || ids.size !== 1)) {
        return res.status(409).json({ ok: false, error: 'Ambiguous legacy Classroom match' });
      }
      if (matches.length && relevant.some(ev => ev.summary === title && matches[0].due_date !== toDateString(ev.due))) {
        // A legacy row has no UID: a changed date could be a different assignment.
        return res.status(409).json({ ok: false, error: 'Ambiguous legacy Classroom match' });
      }
    }

    // 5. Create or reschedule, keyed by child + stable ICS UID (not title/date)
    const toInsert = [];
    const toUpdate = [];
    const seen = new Set();
    let skipped = 0;
    for (const ev of relevant) {
      const dueStr = toDateString(ev.due);
      const id = idForUid(ev.uid || `${ev.summary}|${dueStr}`);
      if (seen.has(id)) { skipped++; continue; }   // same event repeated inside one feed
      seen.add(id);
      const title = truncateTitle(ev.summary);
      const known = existingById.get(id) || legacy.find(t => t.original_text === ev.summary);
      if (known) {
        const patch = {};
        if (known.due_date !== dueStr) patch.due_date = dueStr;
        if (known.parsed_title !== title) {
          patch.parsed_title = title;
          patch.original_text = ev.summary;
          patch.subject = guessSubject(ev.summary);
        }
        if (Object.keys(patch).length) toUpdate.push({ id: known.id, patch });
        else skipped++;
        continue;
      }
      const daysUntil = Math.round((ev.due - new Date()) / 86400000);
      toInsert.push({
        id,
        type: 'homework',
        original_text: ev.summary,
        parsed_title: title,
        subject: guessSubject(ev.summary),
        due_date: dueStr,
        points: null,
        priority: daysUntil <= 2 ? 'high' : daysUntil <= 7 ? 'med' : 'low',
        is_done: false,
        source: 'classroom',
        kid_id: KID_ID,
        created_at: new Date().toISOString()
      });
    }

    // 6. Apply — inserts first, then reschedules (due date/title only, is_done untouched)
    let inserted = 0, updated = 0, failed = 0;
    if (toInsert.length) {
      const insRes = await fetch(`${SUPABASE_URL}/rest/v1/tasks`, {
        method: 'POST',
        headers: { ...authHeaders(SUPABASE_KEY), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify(toInsert)
      });
      if (!insRes.ok) {
        const errTxt = await insRes.text();
        return res.status(502).json({ ok: false, error: 'Supabase insert failed: ' + errTxt.slice(0, 200) });
      }
      inserted = toInsert.length;
    }
    const PATCH_CONCURRENCY = 4;
    for (let start = 0; start < toUpdate.length; start += PATCH_CONCURRENCY) {
      const batch = toUpdate.slice(start, start + PATCH_CONCURRENCY);
      const results = await Promise.all(batch.map(async ({ id, patch }) => {
        const upRes = await fetch(`${SUPABASE_URL}/rest/v1/tasks?id=eq.${encodeURIComponent(id)}&source=eq.classroom&kid_id=eq.${KID_ID}&select=id`, {
          method: 'PATCH',
          headers: { ...authHeaders(SUPABASE_KEY), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
          body: JSON.stringify(patch)
        });
        try {
          const rows = upRes.ok ? await upRes.json() : null;
          return Array.isArray(rows) && rows.length === 1 && rows[0]?.id === id;
        } catch { return false; }
      }));
      for (const ok of results) {
        if (ok) updated++;
        else failed++;
      }
    }

    return res.status(failed ? 207 : 200).json({
      ok: failed === 0,
      imported: inserted,
      updated,
      skipped,
      failed
    });
  } catch (err) {
    console.error('Classroom sync error:', err);
    return res.status(500).json({ ok: false, error: 'Classroom sync failed' });
  }
}

function authHeaders(key) {
  return { 'apikey': key, 'Authorization': `Bearer ${key}` };
}

function cutoffDate() {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  return cutoff;
}

function truncateTitle(summary) {
  return summary.length > 80 ? summary.slice(0, 77) + '...' : summary;
}

function toDateString(date) {
  return date.toISOString().slice(0, 10);
}

// Stable per-child identity from the iCal UID, so a rescheduled assignment is the same task.
export function idForUid(uid, kidId = KID_ID) {
  const input = `${kidId}|${uid}`;
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = (Math.imul(h2 + c, 31) ^ (h1 >>> 3)) >>> 0;
  }
  return 'gcu' + h1.toString(36).padStart(7, '0') + h2.toString(36).padStart(7, '0');
}

// ── Minimal ICS parser ──
export function parseICSAll(ics) {
  if (typeof ics !== 'string' || ics.length > 1_000_000) throw new Error('Invalid or oversized iCal feed');
  const events = [];
  const unfolded = ics.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') { if (cur) events.push(finalize(cur)); cur = null; continue; }
    if (!cur) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const rawKey = line.slice(0, idx);
    const value = line.slice(idx + 1);
    const parts = rawKey.split(';');
    const key = parts[0];
    const tzMatch = parts.map(p => p.match(/^TZID=(.+)$/i)).find(Boolean);
    const tzid = tzMatch ? tzMatch[1] : null;
    if (key === 'SUMMARY') cur.summary = unescapeICS(value);
    if (key === 'DTSTART') { cur.dtstart = value; cur.dtstartTz = tzid; }
    if (key === 'DTEND') { cur.dtend = value; cur.dtendTz = tzid; }
    if (key === 'DESCRIPTION') cur.description = unescapeICS(value).slice(0, 300);
    if (key === 'UID') cur.uid = value;
  }
  return events;
}

export function parseICS(ics) {
  return parseICSAll(ics).filter(e => e.summary && e.due);
}

function finalize(ev) {
  // Classroom due dates are usually DTEND (all-day, exclusive) or DTSTART
  const raw = ev.dtend || ev.dtstart || '';
  const tzid = ev.dtend ? ev.dtendTz : ev.dtstartTz;
  ev.due = parseICSDate(raw, !!ev.dtend, tzid);
  return ev;
}

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

// Returns the Bangkok calendar date the event falls on (as UTC midnight), because
// due_date is stored as a local-date string.
export function parseICSDate(v, isEnd, tzid = null) {
  if (!v) return null;
  // All-day: YYYYMMDD — DTEND is exclusive, so subtract 1 day
  const m1 = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m1) {
    const d = new Date(Date.UTC(+m1[1], +m1[2] - 1, +m1[3]));
    if (isEnd) d.setUTCDate(d.getUTCDate() - 1);
    return d;
  }
  // Timestamp: YYYYMMDDTHHMMSS(Z)
  const m2 = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (m2) {
    const literal = Date.UTC(+m2[1], +m2[2] - 1, +m2[3], +m2[4], +m2[5], +m2[6]);
    let utcMs;
    if (m2[7]) utcMs = literal;                                   // explicit UTC
    else if (tzid && !/^Asia\/Bangkok$/i.test(tzid)) {
      try {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: tzid, year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
        }).formatToParts(new Date(literal));
        const fields = Object.fromEntries(parts.map(p => [p.type, p.value]));
        const represented = Date.UTC(+fields.year, +fields.month - 1, +fields.day,
          +fields.hour, +fields.minute, +fields.second);
        utcMs = literal - (represented - literal);
      } catch {
        utcMs = literal - BANGKOK_OFFSET_MS; // unknown zone: preserve legacy local fallback
      }
    } else utcMs = literal - BANGKOK_OFFSET_MS;                    // local Bangkok wall time
    const bkk = new Date(utcMs + BANGKOK_OFFSET_MS);
    return new Date(Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth(), bkk.getUTCDate()));
  }
  return null;
}

function unescapeICS(s) {
  return s.replace(/\\n/g, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();
}

export function guessSubject(title) {
  const t = String(title).toLowerCase();
  if (/math|คณิต|เลข/.test(t)) return 'Math';
  if (/thai|ไทย/.test(t)) return 'Thai';
  if (/english|eng|อังกฤษ/.test(t)) return 'English';
  if (/science|วิทย|sci/.test(t)) return 'Science';
  if (/social|สังคม|history|ประวัติ/.test(t)) return 'Social';
  if (/chinese|จีน/.test(t)) return 'Chinese';
  if (/pe |พละ|sport|กีฬา/.test(t)) return 'PE';
  return 'Other';
}
