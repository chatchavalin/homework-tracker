import test from 'node:test';
import assert from 'node:assert/strict';
import telegramWebhook from '../api/telegram-webhook.js';
import classroomSync, { idForUid } from '../api/classroom-sync.js';

function withEnv(env, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

function fakeRes() {
  const rec = { status: null, body: null };
  return {
    rec,
    status(code) { rec.status = code; return this; },
    json(body) { rec.body = body; return this; },
  };
}

test('sender-locked kid cannot be reassigned by an R/M reply to a pending item', async () => {
  await withEnv({
    TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
    TELEGRAM_CHAT_RYUJI: '111',
    TELEGRAM_CHAT_MIKI: '222',
    TELEGRAM_BOT_TOKEN: '',
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_ANON_KEY: 'anon',
    OPENCODE_GO_API_KEY: 'ai-key',
  }, async () => {
    const original = globalThis.fetch;
    const inserted = [];
    const calls = [];
    globalThis.fetch = async (url, opts = {}) => {
      const method = opts.method || 'GET';
      calls.push({ url: String(url), method });
      if (String(url).includes('/rest/v1/pending_intake')) {
        if (method === 'GET') return Response.json([{ message: 'math worksheet p.5' }]);
        return new Response(null, { status: 204 });
      }
      if (String(url).startsWith('https://opencode.ai/')) {
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                kid_id: null, record: 'task', parsed_title: 'Math worksheet p.5',
                subject: 'Math', type: 'homework', due_date: '2030-01-10',
                priority: 'med', repeat: null, repeat_dow: null,
              }),
            },
          }],
        });
      }
      if (String(url).includes('/rest/v1/tasks') && method === 'POST') {
        inserted.push(JSON.parse(opts.body));
        return new Response(null, { status: 204 });
      }
      throw new Error('unexpected fetch: ' + method + ' ' + url);
    };
    try {
      const res = fakeRes();
      await telegramWebhook({
        method: 'POST',
        headers: { 'x-telegram-bot-api-secret-token': 'hook-secret' },
        body: { message: { chat: { id: 111 }, text: 'M' } },
      }, res);
      assert.equal(res.rec.status, 200);
      assert.equal(res.rec.body.ok, true);
      assert.equal(inserted.length, 1, 'task inserted once');
      assert.equal(inserted[0].kid_id, 'ryuji', 'sender (Ryuji chat) must lock the kid');
    } finally {
      globalThis.fetch = original;
    }
  });
});

test('classroom sync bounds concurrent PATCH updates while preserving counts', async () => {
  const N = 6;
  const UIDs = Array.from({ length: N }, (_, i) => `bulk-${i + 1}@classroom`);
  const base = new Date(Date.now() + 30 * 86400000);
  const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
  const dueDate = base.toISOString().slice(0, 10);
  const prev = new Date(base.getTime() - 86400000).toISOString().slice(0, 10);

  const ics = [
    'BEGIN:VCALENDAR',
    ...UIDs.flatMap((uid, i) => [
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `SUMMARY:Assignment ${i + 1}`,
      `DTSTART;VALUE=DATE:${ymd(base)}`,
      `DTEND;VALUE=DATE:${ymd(new Date(base.getTime() + 86400000))}`,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ].join('\r\n');

  const existing = UIDs.map((uid, i) => ({
    id: idForUid(uid, 'miki'),
    kid_id: 'miki',
    original_text: `Assignment ${i + 1}`,
    parsed_title: `Assignment ${i + 1}`,
    due_date: prev,
  }));

  await withEnv({
    SUPABASE_URL: 'https://db.test',
    SUPABASE_ANON_KEY: 'anon-test',
    CLASSROOM_ICS_URL: 'https://feed.test/private.ics',
    CLASSROOM_INTAKE_SECRET: 'sync-secret',
  }, async () => {
    const original = globalThis.fetch;
    let active = 0;
    let maxActive = 0;
    let patchCalls = 0;
    globalThis.fetch = async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (String(url).startsWith('https://feed.test')) {
        return { ok: true, status: 200, text: async () => ics };
      }
      if (String(url).includes('/rest/v1/tasks?source=eq.classroom')) {
        return { ok: true, status: 200, json: async () => existing };
      }
      if (method === 'PATCH') {
        patchCalls++;
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(r => setTimeout(r, 15));
        active--;
        const id = new URL(String(url)).searchParams.get('id').slice(3);
        return { ok: true, status: 200, json: async () => [{ id }] };
      }
      throw new Error('unexpected fetch: ' + method + ' ' + url);
    };
    try {
      const res = fakeRes();
      await classroomSync({
        method: 'GET',
        query: {},
        headers: { authorization: 'Bearer sync-secret' },
      }, res);
      assert.equal(res.rec.status, 200);
      assert.equal(res.rec.body.updated, N);
      assert.equal(patchCalls, N, 'one PATCH per changed assignment');
      assert.ok(maxActive <= 4, `PATCH concurrency must stay bounded (peak ${maxActive})`);
      assert.ok(maxActive > 1, `independent PATCHes should overlap (peak ${maxActive})`);
    } finally {
      globalThis.fetch = original;
    }
  });
});
