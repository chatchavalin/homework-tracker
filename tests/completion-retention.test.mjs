import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const h=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const src=h.slice(h.indexOf('function processRecurringTasks()'),h.indexOf('async function loadAll('));
const now='2026-12-24T08:00:00Z';
class Clock extends Date {constructor(...args){super(...(args.length?args:[now]))}}
for(const [label,stamp,due,weekly,expected] of [['late completion today',now,'2026-12-22',true,true],['ordinary homework',now,'2026-12-20',false,true],['previous weekly occurrence','2026-12-18T00:00:00Z','2026-12-18',true,false],['missing completion date',null,'2026-12-18',true,true],['completed early','2026-12-20T00:00:00Z','2026-12-22',true,true]])test(label,()=>{
 const task={is_done:true,done_at:stamp,due_date:due,recurring_weekly:weekly};
 vm.runInNewContext(src+'\nprocessRecurringTasks()',{Date:Clock,STATE:{tasks:[task]},USE_LOCAL:true,saveLocal(){},effType:()=> 'homework',detectWeeklyDow:()=>null,isRecurring:t=>t.recurring_weekly,nextDowDate:()=> '2026-12-25'});
 assert.equal(task.is_done,expected);if(expected)assert.equal(task.due_date,due);
});
