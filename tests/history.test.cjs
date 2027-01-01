const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {read}=require('../android/runtime/source.cjs');
const effect=[read('effect.js'),read('sonic-path.ts').replace(/^'use strict';\n/,'')].join('\n')+'\n';
const source=read('durable.ts');
const globals={process,setTimeout,clearTimeout,setImmediate,AbortController};
const transcript=vm.runInNewContext(effect+source+'\n({Effect,transcriptEntries});',{...globals});
const transcriptEntries=(...args)=>transcript.Effect.runPromise(transcript.transcriptEntries(...args));
const entry=id=>({id,kind:'sonic.legacy',model:[{role:'user',content:String(id)}]});
const snapshot=(entries,before)=>({entries,before,docs:{}});
function store(entries) {
  const calls=[];
  return {calls,async entries(query,limit,cursor=0) {
    calls.push({...query,limit,cursor});
    const matches=entries.filter(e=>(query.minEntryId===undefined || e.id>=query.minEntryId) && e.id<=query.maxEntryId);
    const items=matches.slice(cursor,cursor+limit);
    return {items,next:cursor+limit<matches.length?cursor+limit:undefined};
  }};
}
const ids=entries=>Array.from(entries,e=>e.id);

test('replay pages through full history, bounded to the watched snapshot',async()=>{
  const all=Array.from({length:651},(_,i)=>entry(i*2+1));
  const root=store(all);
  const view=snapshot(all.slice(350,650),all[349].id);
  const result=await transcriptEntries(root,view,view,true,{});
  assert.deepEqual(ids(result),ids(all.slice(0,650)));
  assert.equal(root.calls.length,5);
  assert(root.calls.every(q=>q.order==='ascending' && q.maxEntryId===all[649].id));
});

test('live windows backfill missing entries without duplicates, even with sparse IDs',async()=>{
  const all=Array.from({length:800},(_,i)=>entry(i*3+1));
  const root=store(all);
  const previous=snapshot(all.slice(0,100));
  const next=snapshot(all.slice(500),all[499].id);
  const result=await transcriptEntries(root,previous,next,false,{});
  assert.deepEqual(ids(result),ids(all.slice(100)));
  assert.equal(root.calls.length,5);
  const overlap=snapshot(all.slice(650));
  assert.deepEqual(ids(await transcriptEntries(root,next,overlap,false,{})),[]);
});

test('overlapping live windows emit only new entries without querying storage',async()=>{
  const all=Array.from({length:500},(_,i)=>entry(i+1));
  const root=store(all);
  const previous=snapshot(all.slice(0,200));
  const next=snapshot(all.slice(150),150);
  assert.deepEqual(ids(await transcriptEntries(root,previous,next,false,{})),ids(all.slice(200)));
  assert.equal(root.calls.length,0);
});

test('empty windows backfill to their boundary and empty histories stay empty',async()=>{
  const all=Array.from({length:400},(_,i)=>entry(i+1));
  const root=store(all);
  assert.deepEqual(ids(await transcriptEntries(root,snapshot(all.slice(0,20)),snapshot([],400),false,{})),ids(all.slice(20)));
  assert.deepEqual(ids(await transcriptEntries(root,snapshot([]),snapshot([]),true,{})),[]);
});

// Exercise the actual update/render path, not only its paging helper.
const updateSource=source.slice(source.indexOf('    const update='),source.indexOf('    // After a restart'));
function renderer(root,initial) {
  const events=[];
  const apply=vm.runInNewContext(`${effect}${source}
  (function(){
    let view=initial,partial='',busy=false,activity='',failed=false,shown=null,pending=null,compacting=false;
    const turn=turnState();
    ${updateSource}
    return (...args)=>Effect.runPromise(update(...args));
  })()`,{...globals,root,initial,ctx:{},emit:e=>events.push(e),
    state:()=>{},tokens:()=>1,text:()=>'',publishApproval:()=>{},maxImageChars:100000,
    message:(m,history)=>[{kind:'user',body:m.content,history}]});
  return {events,apply};
}

test('replay renders all stored messages and counts all legacy usage',async()=>{
  const all=Array.from({length:410},(_,i)=>entry(i+1));
  const view=snapshot(all.slice(-150),260);
  const {events,apply}=renderer(store(all),view);
  await apply(view,true);
  assert.equal(events[0].kind,'history');
  assert.equal(events[0].partial,false);
  assert.equal(events[0].tokens,410);
  assert.deepEqual(events.filter(e=>e.kind==='user').map(e=>e.body),all.map(e=>e.model[0].content));
  assert.equal(events.at(-1).kind,'ready');
});

test('one live entry containing over 150 messages renders every message',async()=>{
  const previous=snapshot([entry(1)]);
  const batch={id:2,model:Array.from({length:240},(_,i)=>({role:'user',content:'live '+i}))};
  const next=snapshot([entry(1),batch]);
  const {events,apply}=renderer(store(next.entries),previous);
  await apply(next);
  assert.deepEqual(events.map(e=>e.body),batch.model.map(m=>m.content));
  await apply(next);
  assert.equal(events.length,240);
});

test('the replay limit counts attached images, not what tools saw',async()=>{
  const image={data:'x'.repeat(400000)};
  const all=[entry(1),entry(2)];
  const events=[];
  const apply=vm.runInNewContext(`${effect}${source}
  (function(){
    let view=initial,partial='',busy=false,activity='',failed=false,shown=null,pending=null,compacting=false;
    const turn=turnState();
    ${updateSource}
    return (...args)=>Effect.runPromise(update(...args));
  })()`,{...globals,root:store(all),initial:snapshot(all),ctx:{},emit:e=>events.push(e),
    state:()=>{},tokens:()=>1,text:()=>'',publishApproval:()=>{},maxImageChars:100000,
    message:m=>[{kind:m.content==='1'?'user':'result',images:[image]}]});
  await apply(snapshot(all),true);
  assert.deepEqual(events.filter(e=>e.images).map(e=>e.kind),['user','result']);
});
