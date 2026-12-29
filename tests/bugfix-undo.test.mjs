import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const h=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const code=h.slice(h.indexOf('async function undoDelete()'),h.indexOf('function showUndoToast('));
for(const prevDone of [true,false]) for(const mode of ['online','offline','missing','quota']) test(`undo restores status and date together: ${prevDone} ${mode}`,async()=>{
 const old={id:'a',is_done:prevDone,done_at:prevDone?'2026-12-01T12:00:00Z':null};
 const before={id:'a',is_done:!prevDone,done_at:prevDone?null:'2026-12-02T12:00:00Z'};
 const row={...before};let queued,write;const noop=()=>{};
 const ctx={STATE:{tasks:[row]},undoStack:{action:prevDone?'uncomplete':'complete',task:old,prevDone},undoTimer:0,clearTimeout,currentLang:'en',toast:noop,hideUndoToast:noop,saveLocal:noop,renderAll:noop,USE_LOCAL:['offline','quota'].includes(mode),queueMutation:(_,op,p)=>{queued={...p};return {persisted:mode!=='quota'}},sb:{from:()=>({update:p=>{write={...p};return {eq:()=>({select:async()=>({data:mode==='missing'?[]:[{id:'a',...p}]})})}}})}};
 await vm.runInNewContext(code+'\nundoDelete()',ctx);
 assert.deepEqual(row,mode==='quota'?before:old);
 if(mode!=='quota')assert.deepEqual({id:'a',...(mode==='online'?write:queued)},old);
});
