'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const protect=require('../tools/offline-guard.cjs');
const raw=fs.readFileSync(path.join(__dirname,'../original/Slate-原始碼/index.html'),'utf8').replace(/\r\n/g,'\n');
const html=protect(require('../tools/ui.cjs')(require('../tools/workflow.cjs')(raw)));
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function part(start,end){
  const a=js.indexOf(start), b=js.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a,start);
  return js.slice(a,b);
}
function setup(){
  const calls=[];
  const items=['private','offline','fresh'].map((id,i)=>({
    id,kind:'image',cat:'char',st:'new',tags:['tag'],chars:[],desc:id,created:i,
    offlineBatch:i<2?'local-20261215':undefined,localOnly:i===0
  }));
  const S={items,set:{ai:true,chars:[{name:'user',refs:['private','offline']}],fixes:[]},
    sample:{json:async prompt=>{calls.push(prompt);return [0];}}};
  const noop=()=>{};
  const ctx=vm.createContext({S,noop,toast:noop,paintCard:noop,render:noop,enterGrid:noop,saveSet:noop,
    setTimeout:f=>f(),clearTimeout:noop,byId:id=>items.find(i=>i.id===id),CAT:{},projOf:noop,
    $:()=>({classList:{add:noop,remove:noop},value:''}),pump:noop});
  vm.runInContext([
    part('/* Slate: offline catalog policy','async function refBitmap'),
    part('const Q={list:','function pump()'),
    part('async function work(it){','function ruleOnly'),
    part('function noteFix(it,before){','async function aiSearch'),
    part('async function aiSearch','/* ---------- rescan'),
    part('function reclassify(list)','async function trashItems'),
    'globalThis.state={Q,refsOf,refOK};'
  ].join('\n'),ctx);
  return {calls,items,S,ctx,Q:ctx.state.Q};
}
test('transformation compiles and remains idempotent',()=>{
  new vm.Script(js);
  assert.equal(protect(html),html);
  assert.match(js,/resumePendingItems\(\);/);
});
test('restart and automatic reference matching skip offline items and preserve labels',()=>{
  const {ctx,items,Q}=setup();
  items[1].st='thinking';
  ctx.resumePendingItems();
  assert.deepEqual([...Q.list],['fresh']);
  assert.deepEqual(items.map(i=>i.st),['rule','rule','new']);
  Q.list.length=0;
  ctx.queueReID();
  assert.deepEqual([...Q.list],['fresh']);
  assert.equal(items[1].desc,'offline');
  assert.equal(items[1].reid,undefined);
});
test('explicit recognition may process regular batch entries but never localOnly entries',async()=>{
  const {ctx,items,Q,calls,S}=setup();
  const secret=items[0];
  const before=structuredClone(secret);
  ctx.reclassify(items);
  ctx.reID(items);
  ctx.enqueue(secret);
  await ctx.work(secret);
  ctx.noteFix(secret,{st:'rule',chars:[]});
  ctx.makeRef(secret,S.set.chars[0]);
  assert.deepEqual(secret,before);
  assert.deepEqual([...Q.list],['offline','fresh']);
  assert.deepEqual([...ctx.state.refsOf(S.set.chars[0])],['offline']);
  assert.equal(ctx.state.refOK({...secret,cok:true,chars:['user']},S.set.chars[0]),false);
  assert.equal(calls.length,0);
});
test('semantic search omits local-only metadata and performs no empty requests',async()=>{
  const {ctx,items,calls,S}=setup();
  await ctx.aiSearch('search');
  assert.equal(calls.length,1);
  assert.doesNotMatch(calls[0],/private/);
  assert.match(calls[0],/fresh/);
  assert.deepEqual([...S.aiHits],['fresh']);
  S.items=[items[0]];
  await ctx.aiSearch('search');
  assert.equal(calls.length,1);
});
