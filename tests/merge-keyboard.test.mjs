import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function section(start,end) {
  const i = html.indexOf(start), j = html.indexOf(end,i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i,j);
}
const merge = section('let mergeBusy', 'function showMergeToast');
for (const scenario of ['offline','local','pending','error','throw','empty','wrong','delete-empty','delete-error','success']) {
  test(`merge: ${scenario}`, async () => {
    const operations = [], success = [], warnings = [];
    const tasks = ['a','b'].map(id => ({id,parsed_title:id,points:1}));
    const STATE = {tasks};
    function query(op) {
      operations.push(op);
      return {eq(field,id) {
        return {async select() {
          if (op === 'update') {
            if (scenario === 'throw') throw Error('offline');
            if (scenario === 'empty') return {data:[]};
            if (scenario === 'wrong') return {data:[{id:'a'}]};
            if (scenario === 'error') return {error:true,data:[{id}]};
          } else {
            if (scenario === 'delete-empty') return {data:[]};
            if (scenario === 'delete-error') throw Error('offline');
          }
          return {data:[{id}]};
        }};
      }};
    }
    const context = {STATE,currentKid:'ryuji',currentLang:'en',USE_LOCAL:scenario==='local',
      navigator:{onLine:scenario!=='offline'},saveLocal(){},renderAll(){},
      getPendingMutations:()=>scenario==='pending'?[{table:'tasks',entity_id:'b'}]:[],
      toast:msg=>warnings.push(msg),showMergeToast:msg=>success.push(msg),
      sb:{from:()=>({update:()=>query('update'),delete:()=>query('delete')})}};
    await vm.runInNewContext(merge+"\nmergeTasksConfirm('a','b')",context);
    const saved = scenario.startsWith('delete-') || scenario==='success';
    assert.deepEqual(operations,saved?['update','delete']:['offline','local','pending'].includes(scenario)?[]:['update']);
    assert.equal(STATE.tasks.some(t=>t.id==='a'),scenario!=='success');
    assert.equal(STATE.tasks.find(t=>t.id==='b').parsed_title,saved?'b + a':'b');
    assert.equal(success.length,Number(scenario==='success'));
    assert.equal(warnings.length,Number(scenario!=='success'));
  });
}

test('kid picker and urgent tasks use native buttons; Escape restores picker focus',()=>{
  assert.match(html,/<button [^>]*id="kid-trigger"[^>]*aria-controls="kid-menu"/);
  assert.match(html,/<button [^>]*onclick="chooseKid\('\$\{k.id\}'\)/);
  assert.match(html,/<button [^>]*class="rightnow-task"[^>]*onclick="toggleTask/);
  const {ctx,els,key} = dialogs();
  ctx.toggleKidMenu();
  assert.equal(els['kid-trigger']['aria-expanded'],'true');
  key('Escape');
  assert.equal(els['kid-menu'].style.display,'none');
  assert.equal(ctx.document.activeElement,els['kid-trigger']);
});
function dialogs(){
  let handler;
  const els = {};
  const document = {getElementById:id=>els[id],addEventListener:(_,fn)=>handler=fn,
    querySelector:s=>els[s.slice(1,-5)]?.open?els[s.slice(1,-5)]:null};
  for(const id of ['kid-trigger','kid-menu','confirm-overlay','confirm-title','confirm-msg','confirm-ok-btn','edit-overlay','edit-title','edit-due','cancel','opener']) {
    els[id]={id,isConnected:true,style:{display:'none'},focus(){document.activeElement=this;},
      setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];},
      classList:{add(){els[id].open=true;},remove(){els[id].open=false;}},
      querySelector:s=>s==='.confirm-cancel'?els.cancel:els['edit-title'],
      querySelectorAll:()=>[els.cancel,els['confirm-ok-btn']],contains:()=>true,tabIndex:0,getClientRects:()=>[1]};
  }
  const ctx={document,currentLang:'en',STATE:{tasks:[{id:'a'}]},effType(){},syncEditTypeFromTitle(){}};
  vm.runInNewContext([section('function toggleKidMenu',"document.addEventListener('click'"),section('function openEditSheet','function setEditSubj'),section('const dialogOpeners','function handleAttach')].join('\n'),ctx);
  els.opener.focus();
  return {ctx,els,key:(key,shiftKey=false)=>handler({key,shiftKey,preventDefault(){}})};
}
test('cancel first, trap Tab, Escape dismisses without deleting and returns focus for both dialogs',()=>{
  const {ctx,els,key}=dialogs();
  let deleted=false;
  ctx.askConfirm('a',()=>deleted=true);
  assert.equal(ctx.document.activeElement,els.cancel);
  key('Tab',true);
  assert.equal(ctx.document.activeElement,els['confirm-ok-btn']);
  key('Tab');
  assert.equal(ctx.document.activeElement,els.cancel);
  key('Escape');
  ctx.runConfirm();
  assert.equal(deleted,false);
  assert.equal(ctx.document.activeElement,els.opener);
  ctx.openEditSheet('a');
  assert.equal(ctx.document.activeElement,els['edit-title']);
  key('Escape');
  assert.equal(els['edit-overlay'].open,false);
  assert.equal(ctx.document.activeElement,els.opener);
});
