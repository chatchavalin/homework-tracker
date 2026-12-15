import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const section = (start,end) => html.slice(html.indexOf(start),html.indexOf(end,html.indexOf(start)));
function harness(online = false) {
  let fail = true, seq = 0;
  const store = new Map(), messages = [], calls = [];
  const elements = new Map();
  const el = id => { if (!elements.has(id)) elements.set(id, { value:'', checked:false, disabled:false, textContent:'', style:{}, classList:{add(){},remove(){},toggle(){}}, focus(){} }); return elements.get(id); };
  const ctx = vm.createContext({
    localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>{if(fail) throw Error('quota');store.set(k,v)}},
    document:{getElementById:el,querySelectorAll:()=>[]}, currentLang:'en', currentKid:'ryuji', USE_LOCAL:!online,
    STATE:{tasks:[],exams:[],topics:[],notes:[]}, uid:()=>String(++seq), toast:x=>messages.push(x), renderAll(){},renderExams(){}, updateOfflineChip(){},saveLocal(){},setBtnLoading(){},
    manualRepeat:false, fabSubject:'Other', fabQDateVal:null, detectWeeklyDow:()=>null,routeTaskType:()=> 'homework',calcPriority:()=> 'normal',looksWeekly:()=>false,
    syncManualTypeFromTitle(){},syncFabTypeFromTitle(){},setQDate(){},closeFab(){},navigator:{},
    parsedResults:[],pendingImages:[],USER_EVENTS:[],splitParsedItemsForSave:items=>({taskItems:items.filter(x=>x.kind==='task'),examItems:items.filter(x=>x.kind==='exam')}),
    renderPendingThumbs(){},showTab(){},uploadTaskPhoto:async()=>null,
    sb:{from:table=>({insert:async rows=>{calls.push({table,rows});return {error:table==='exams'?Error('offline'):null}}})},
    console:{warn(){},error(){}},Date,JSON,Map,Set,Error
  });
  vm.runInContext(section('function safeReadArray(', 'let pendingReplay = null;'),ctx);
  vm.runInContext(section('async function addManual()', '/* ═══════════════════════════════════════\n   EXAM ACTIONS'),ctx);
  vm.runInContext(section('async function fabAddTask()', '/* ═══════════════════════════════════════\n   PARENT VERDICT'),ctx);
  vm.runInContext(section('async function confirmParsed()', '/* ═══════════════════════════════════════\n   LINE NOTIFY'),ctx);
  return {ctx,el,messages,calls,store,allow:()=>fail=false};
}
for (const [name,input] of [['addManual','f-title'],['fabAddTask','fab-title-inp']]) {
  test(`${name} retains draft on quota failure and retries exactly once`,async()=>{
    const h=harness(); h.el(input).value='Math homework';
    await h.ctx[name]();
    assert.equal(h.el(input).value,'Math homework'); assert.equal(h.ctx.STATE.tasks.length,0);
    assert.ok(h.messages.some(x=>/NOT saved/.test(x))); assert.ok(!h.messages.some(x=>x.startsWith('✅')));
    h.allow(); await h.ctx[name]();
    assert.equal(h.el(input).value,''); assert.equal(h.ctx.STATE.tasks.length,1);
    assert.equal(JSON.parse(h.store.get('ht_pending_mutations')).length,1);
  });
}
test('photo partial remote success and queue failure retries only unsaved selection',async()=>{
  const h=harness(true); h.ctx.parsedResults=[{kind:'task',parsed_title:'Math'}, {kind:'exam',parsed_title:'Exam'}];
  h.el('pi-0').checked=h.el('pi-1').checked=true;
  await h.ctx.confirmParsed();
  assert.equal(h.el('pi-0').checked,false); assert.equal(h.el('pi-0').disabled,true);
  assert.equal(h.el('pi-1').checked,true); assert.equal(h.ctx.STATE.tasks.length,1); assert.equal(h.ctx.STATE.exams.length,0);
  assert.ok(!h.messages.some(x=>x.startsWith('✅')));
  h.allow(); await h.ctx.confirmParsed();
  assert.equal(h.calls.filter(x=>x.table==='tasks').length,1);
  assert.equal(h.ctx.STATE.exams.length,1); assert.equal(JSON.parse(h.store.get('ht_pending_mutations')).length,1);
});
test('Telegram manual test is disabled without a notify request',()=>{
  assert.match(html, /<button[^>]*id="settings-test-btn"[^>]*disabled/);
  assert.doesNotMatch(section('async function testTelegram()', 'function scheduleLineCheck()'), /fetch|CRON_SECRET/);
});
