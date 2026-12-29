import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../index.html',import.meta.url),'utf8');
function fixture(){
 const noop=()=>{}, button={style:{}}, events={};
 const c=vm.createContext({currentKid:'ryuji',currentLang:'en',KIDS:{miki:{},ryuji:{}}, USE_LOCAL:true,remoteLoadAllowed:false,storageWriteFailed:false,localStorage:{setItem:noop},applyKidTheme:noop,updateAppTitle:noop,renderKidSwitcher:noop,loadFromLocal:noop,renderAll:noop,setSyncing:noop,toast:noop,setupRealtime:noop,updateSyncStatusUI:noop,loadAll:async()=>true,getPendingMutations:()=>[],navigator:{onLine:true},document:{addEventListener:noop,querySelector:()=>null,getElementById:id=>id==='sync-btn'?button:null},window:{addEventListener:(k,v)=>events[k]=v},clearTimeout:noop,setTimeout:fn=>{events.timer=fn},console:{warn:noop}});
 const block=(start,end)=>src.slice(src.indexOf(start),src.indexOf('\n}',src.indexOf(end,src.indexOf(start)))+2);
 vm.runInContext([block('let loadGeneration','function switchKid'),block('let syncRetryTimer','function setSyncStatus'),block('async function retrySupabase','async function retrySupabase')].join('\n'),c);
 return {c,button,events};
}
const tick=()=>new Promise(r=>setImmediate(r));
test('successful profile refresh clears previous error and offline mode',async()=>{const {c,button}=fixture();c.setSyncStatus(false);c.switchKid('miki');await tick();assert.equal(button.style.display,'none');assert.equal(c.USE_LOCAL,false)});
test('failed connection stays visible, online recovery uses one load and no replay',async()=>{const {c,button,events}=fixture();let loads=0;c.loadAll=async()=>{if(++loads===1)throw Error('offline');return true};c.setSyncStatus(false);events.timer();await tick();assert.equal(button.style.display,'inline-block');events.online();events.online();await tick();assert.equal(loads,2);assert.equal(button.style.display,'none');assert.equal(c.USE_LOCAL,false)});
test('background recovery leaves pending edits alone; manual retry replays once',async()=>{const {c,events}=fixture();let n=0;c.getPendingMutations=()=>[{}];c.replayPendingMutations=async()=>({sent:++n});c.setSyncStatus(false);events.online();await tick();assert.equal(c.USE_LOCAL,true);await Promise.all([c.retrySupabase(),c.retrySupabase()]);assert.equal(n,1);assert.equal(c.USE_LOCAL,false)});
