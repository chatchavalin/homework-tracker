import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const configStart = html.indexOf('const SUPABASE_URL');
const stateStart = html.indexOf('let STATE = {', configStart);
const configSource = html.slice(configStart, stateStart);

const initStart = html.indexOf('let USE_LOCAL = false;');
const initEnd = html.indexOf('LOCALSTORAGE FALLBACK', initStart);
const initSource = html.slice(initStart, html.lastIndexOf('/*', initEnd));

const loadAllStart = html.indexOf('async function loadAll(');
const realtimeEnd = html.indexOf('REAL-TIME SUBSCRIPTIONS', loadAllStart);
const loadAllSource = html.slice(loadAllStart, html.lastIndexOf('/*', realtimeEnd));

const realtimeStart = html.indexOf('function setupRealtime()');
const dateHelpers = html.indexOf('DATE HELPERS', realtimeStart);
const realtimeSource = html.slice(realtimeStart, html.lastIndexOf('/*', dateHelpers));

function configContext() {
  const ctx = vm.createContext({ console });
  vm.runInContext(configSource, ctx);
  return ctx;
}

test('Supabase config never evaluates supabase.createClient when the CDN script is blocked', () => {
  const ctx = vm.createContext({ console });
  assert.doesNotThrow(() => vm.runInContext(configSource, ctx));
  assert.equal(vm.runInContext('typeof supabase', ctx), 'undefined');
  const api = vm.runInContext('({ initSupabaseClient })', ctx);
  assert.equal(api.initSupabaseClient(), false);
  assert.equal(vm.runInContext('sb', ctx), null);
  assert.equal(vm.runInContext('supabaseUnavailable', ctx), true);
});

test('Supabase client is created only through the guarded factory and tolerates CDN failure', () => {
  const ctx = configContext();
  assert.equal(vm.runInContext('initSupabaseClient()', ctx), false);
  assert.equal(vm.runInContext('sb', ctx), null);

  vm.runInContext("globalThis.supabase = { createClient() { throw new Error('boom'); } };", ctx);
  assert.equal(vm.runInContext('initSupabaseClient()', ctx), false);
  assert.equal(vm.runInContext('sb', ctx), null);

  vm.runInContext("globalThis.supabase = { createClient(url) { return { url, kind: 'fake-client' }; } };", ctx);
  assert.equal(vm.runInContext('initSupabaseClient()', ctx), true);
  assert.equal(vm.runInContext('sb.kind', ctx), 'fake-client');
  assert.equal(vm.runInContext('sb.url', ctx), vm.runInContext('SUPABASE_URL', ctx));
});

test('loading screen exposes a clear CDN-blocked message with retry and offline actions', () => {
  const loading = html.slice(html.indexOf('<div class="loading-screen"'), html.indexOf('<div id="app"'));
  assert.match(loading, /id="loading-status"/);
  assert.match(loading, /id="loading-fallback"[^>]*role="alert"/);
  assert.match(loading, /id="loading-fallback-msg"/);
  assert.match(loading, /id="loading-retry-btn"[^>]*onclick="location\.reload\(\)"/);
  assert.match(loading, /id="loading-offline-btn"[^>]*onclick="continueInOfflineMode\(\)"/);
  assert.match(html, /function initSupabaseClient\(/);
  assert.match(html, /typeof supabase === 'undefined'/);
  assert.doesNotMatch(html, /^const sb = supabase\.createClient/m, 'top-level createClient must not run when the CDN is blocked');
});

test('loadAll fails fast without a Supabase client instead of calling undefined supabase', async () => {
  const syncing = [];
  const ctx = vm.createContext({
    console,
    currentKid: 'ryuji',
    loadGeneration: 0,
    remoteLoadAllowed: true,
    USE_LOCAL: true,
    STATE: { allTasks: [], tasks: [], exams: [], topics: [] },
    sb: null,
    setSyncing: value => syncing.push(value)
  });
  vm.runInContext(loadAllSource, ctx);
  await assert.rejects(() => vm.runInContext('loadAll()', ctx), /supabase/i);
  assert.deepEqual(syncing, [false]);
});

test('setupRealtime is a no-op when no Supabase client exists', () => {
  const ctx = vm.createContext({ console, sb: null });
  assert.doesNotThrow(() => vm.runInContext(`${realtimeSource}\nsetupRealtime();`, ctx));
});

test('init routes to built-in offline/local mode when Supabase CDN is unavailable', async () => {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, {
      id, textContent: '', style: {}, className: '',
      classList: { add() {}, remove() {}, toggle() {} }
    });
    return elements.get(id);
  };
  let noticeShown = false;
  let localLoaded = false;
  const statuses = [];
  const toasts = [];
  const ctx = vm.createContext({
    console,
    currentLang: 'th',
    currentKid: 'ryuji',
    document: { getElementById: id => el(id) },
    getCurrentThemeId: () => 'default',
    applyAppTheme() {},
    updateAppTitle() {},
    renderThemePicker() {},
    loadApiKeyInput() {},
    scheduleLineCheck() {},
    autoResetRecurringTasks() {},
    renderAll() {},
    applyLang() {},
    updateParentStatus() {},
    updateOfflineChip() {},
    setSyncing() {},
    setSyncStatus(ok) { statuses.push(ok); },
    loadFromLocal() { localLoaded = true; },
    toast(msg) { toasts.push(msg); },
    setupRealtime() {},
    initSupabaseClient: () => false,
    showSupabaseUnavailableNotice: async () => { noticeShown = true; },
    supabaseUnavailableMessage: () => 'offline fallback message',
    loadAll: async () => { throw new Error('loadAll must not run without a client'); }
  });
  vm.runInContext(initSource, ctx);
  await vm.runInContext('init()', ctx);

  assert.equal(noticeShown, true, 'the user must see why the app is starting offline');
  assert.equal(vm.runInContext('USE_LOCAL', ctx), true, 'offline/local mode must be active');
  assert.equal(localLoaded, true, 'local data must be loaded');
  assert.deepEqual(statuses, [false]);
  assert.equal(el('loading-screen').style.display, 'none');
  assert.equal(el('app').style.display, 'flex');
  assert.ok(toasts.some(msg => /ออฟไลน์/.test(msg)), 'an offline mode toast must be shown');
});
