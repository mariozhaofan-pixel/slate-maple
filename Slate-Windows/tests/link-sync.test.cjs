'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8').replace(/\r\n/g,'\n');
const raw=read('original/Slate-原始碼/index.html');
const html=['workflow','ui','offline-guard','link-sync'].reduce((h,k)=>require('../tools/'+k+'.cjs')(h),raw);
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
test('linked build starts without physical import or inbox scans',()=>{
  new vm.Script(js);
  assert.ok(js.includes('it.sourcePath||J(S.root,it.rel)'));
  assert.ok(js.includes("if(mode==='index')ruleOnly(it);"));
  assert.doesNotMatch(js,/function importOne\(|function walk\(|F\.mkdir\(J\(S.root,INBOX\)/);
  assert.equal(require('../tools/link-sync.cjs')(html),html);
});
function setup(since=0){
  let i=0;
  const roots=['D:/A','D:/B'].map(path=>({path,kind:'folder',since,createdAt:1000}));
  const entries=[],jobs=[],messages=[];
  const keyPath=p=>p.toLowerCase();
  const S={set:{chars:[]},items:[],tray:[],sel:new Set(),importing:0};
  const ctx=vm.createContext({window:{dispatchEvent(){},slate:{sources:{
    list:async()=>roots,scan:async()=>({entries}),add:async()=>roots
  }}},Event,S,jobs,activeLibrary:true,Date:{now:()=>ctx.clock},clock:5000,
    enqueue:it=>jobs.push(it),newItem:(p,o,st)=>({id:String(++i),kind:'image',cat:'inbox',st:'new',created:st.birthtimeMs}),
    keyPath,kindOf:()=> 'image',baseOf:p=>p.split('/').pop(),validRel:()=>true,
    within:(p,d)=>keyPath(p).startsWith(keyPath(d)+'/')||keyPath(p)===keyPath(d),
    J:(...a)=>a.join('/'),FU:new Map(),PROBE:new Map(),dropThumb(){},Q:{list:[]},
    ruleOnly(it){it.st='rule'},save(){},saveSet(){},render(){},toast:m=>messages.push(m),flushLibrary(){}});
  const run=code=>vm.runInContext(code,ctx);
  run(read('tools/link-runtime.js'));
  function add(p,identity,birthtimeMs=100){
    const entry={p,root:p.slice(0,4),identity,st:{size:64,birthtimeMs,mtimeMs:birthtimeMs}};
    entries.push(entry);
    return entry;
  }
  return {S,run,add,entries,roots,jobs,ctx,messages};
}
test('initial indexing is offline, path comparison ignores case but keeps distinct folders',async()=>{
  const {S,add,run}=setup();
  add('D:/A/x.png','1');add('D:/A/X.png','1');add('D:/B/x.png','2');
  await run("syncLinks(true,{initial:['D:/A','D:/B']})");
  assert.equal(S.items.length,2);
  for(const item of S.items){
    assert.equal(item.linkedProbe,'index');
    assert.equal(item.offlineBatch,'folder-initial');
    assert.equal(item.rel,'_linked/'+item.id+'/x.png');
  }
});
test('restored older entries match before since filter, disconnection, rename and refresh preserve tags',async()=>{
  const {S,run,add,entries,ctx,jobs}=setup(1000);
  const old={id:'old',name:'old.png',sourcePath:'D:/A/old.png',sourceRoot:'D:/A',identity:'1',created:101,
    sourceMtime:100,size:64,st:'done',tags:['test']};
  S.items.push(old);
  add('D:/A/old.png','1');add('D:/A/preexisting.png','2');
  await run('syncLinks(false)');
  assert.equal(S.items.length,1);assert.ok(!old.missing);
  entries.length=0;
  await run('syncLinks(false)');
  assert.equal(old.missing,true);
  const entry=add('D:/B/new.png','1');
  await run('syncLinks(false)');
  assert.ok(!old.missing);assert.equal(old.name,'new.png');
  assert.equal(jobs.length,0);
  entry.st.size++;
  await run('syncLinks(false)');
  assert.equal(jobs.length,0);
  ctx.clock+=3000;
  await run('syncLinks(false)');
  assert.equal(jobs[0],old);assert.equal(old.linkedProbe,'refresh');
  assert.deepEqual(old.tags,['test']);assert.equal(old.st,'done');
});
test('new watched files wait until stable and explicit selection restores a removed entry',async()=>{
  const {S,run,add,ctx}=setup(1000);
  const entry=add('D:/A/y.png','2',2000);
  await run('syncLinks(false)');
  ctx.clock+=3000;entry.st.size++;
  await run('syncLinks(false)');assert.equal(S.items.length,0);
  ctx.clock+=3000;
  await run('syncLinks(false)');assert.equal(S.items.length,1);
  assert.equal(S.items[0].offlineBatch,undefined);
  await run('forgetLinked(S.items)');run('detachLinkedItems(S.items)');
  await run('syncLinks(false)');ctx.clock+=3000;await run('syncLinks(false)');
  assert.equal(S.items.length,0);
  await run("addLinks(['D:/A/y.png'],true,['D:/A/y.png'])");
  assert.equal(S.items.length,1);
});
test('source list errors retain index and report failure',async()=>{
  const {S,run,messages}=setup();
  S.items.push({id:'old',sourcePath:'D:/A/x.png'});
  await run("window.slate.sources.list=async()=>{throw Error('EIO')};rescan(false)");
  assert.match(messages[0],/EIO/);
  assert.equal(S.items.length,1);assert.ok(!S.items[0].missing);
});

