'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const raw=fs.readFileSync(path.join(__dirname,'../original/Slate-原始碼/index.html'),'utf8').replace(/\r\n/g,'\n');
const html=['workflow','ui','offline-guard','link-sync','virtual-library'].reduce((buf,file)=>require('../tools/'+file+'.cjs')(buf),raw);
const body=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function piece(a,b){
  const i=body.indexOf(a),j=body.indexOf(b,i+1);
  assert(i>=0 && j>i,a);return body.slice(i,j);
}
function fixture(){
  const p={id:'pid',name:'原项目',dir:'原项目'};
  const c={id:'cid',name:'女主',proj:'pid',refs:['1','2']};
  const make=(id,extra)=>({id,proj:p.id,chars:[c.name],name:'同名.jpg',rel:'原项目/人物/女主/同名.jpg',...extra});
  const S={proj:p.id,char:c.name,set:{projs:[p],chars:[c]},items:[make('1',{}),make('2',{sourcePath:'C:/角色/同名.jpg'})],
    sel:new Set(['1','2']),tray:['2','1'],aiHits:['1','2']};
  const calls=[],noop=()=>{};
  const ctx=vm.createContext({
    S,confirmBox:async()=>true,busy:()=>false,validName:()=>'',charErr:()=>'',safe:x=>x,byId:id=>S.items.find(it=>it.id===id),
    save:()=>calls.push('index'),saveSet:()=>calls.push('settings'),toast:msg=>calls.push(msg),render:noop,
    pathOf:it=>it.sourcePath||'D:/库/'+it.rel,pad:n=>String(n).padStart(2,'0'),trayTags:()=>[{bare:'图1'},{bare:'图2'}],
    PROBE:new Map(),FU:new Map(),Q:{list:['1','2']},dropThumb:noop,keyPath:p=>p.toLowerCase(),linkStable:new Map(),
    window:{slate:{exportTray:async entries=>{calls.push(entries);return {count:entries.length,dir:'D:/导出'}}}}
  });
  vm.runInContext([
    piece('async function place()', '/* ---------- thumbnails & probing'),
    piece('let exportingTray=', '/* ---------- modals'),
    piece('async function renameProj(', '// 名单文件（.json）'),
    piece('function excludesLinked()', 'function linkPermission('),
    piece('async function trashItems(', "$('#drawer').onclick=")
  ].join('\n'),ctx);
  return {S,c,p,calls,ctx};
}
test('transformed workflow has no media move/delete operation',()=>{
  new vm.Script(body);
  assert.doesNotMatch(body,/\bpruneDirs\(|\bmoveFile\(|\bmoveChars\(|\btargetDir\(|\.trashItem\(|\.rmdir\(|移到回收站|J\(S.root,p.dir\)/);
  assert.equal((body.match(/F\.rename\(/g)||[]).length,2); // JSON replacement and thumbnail cache only.
  assert.equal((body.match(/F\.copyFile\(/g)||[]).length,1); // Recovery backup of library pointer.
  assert.match(body,/导出编号副本/);
});
test('project and role actions preserve both kinds of physical paths',async()=>{
  const {S,c,p,ctx}=fixture();
  const loc=()=>S.items.map(it=>[it.rel,it.sourcePath,it.name]);
  const original=loc();
  await ctx.place(S.items[1]);
  assert(await ctx.renameProj(p,'修改项目'));
  assert.equal(p.name,'修改项目');
  assert(await ctx.renameChar(c,'改名角色'));
  assert(S.items.every(i=>i.chars[0]==='改名角色'));
  assert(await ctx.deleteProj(p));
  assert.equal(c.proj,'');
  assert(S.items.every(i=>i.proj==='other'));
  assert(await ctx.deleteChar(c));
  assert(S.items.every(i=>!i.chars.length));
  assert.deepEqual(loc(),original);
});
test('remove is cancelable, excludes linked paths and detaches references',async()=>{
  const {S,c,ctx}=fixture();
  ctx.confirmBox=async()=>false;
  await ctx.trashItems(S.items);assert.equal(S.items.length,2);assert.equal(S.set.linkExcluded,undefined);
  ctx.confirmBox=async()=>true;
  await ctx.trashItems(S.items);
  assert.equal(S.items.length+S.sel.size+S.tray.length+S.aiHits.length+c.refs.length+ctx.Q.list.length,0);
  assert.deepEqual(Array.from(S.set.linkExcluded),['c:/角色/同名.jpg']);
});
test('tray only uses explicit numbered-copy export, preserves order and cancellation',async()=>{
  const {S,calls,ctx}=fixture();
  await ctx.trayPrep();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])),[
    {path:'C:/角色/同名.jpg',name:'01_图1_同名.jpg'},
    {path:'D:/库/原项目/人物/女主/同名.jpg',name:'02_图2_同名.jpg'}
  ]);
  ctx.window.slate.exportTray=async()=>({count:0});
  calls.length=0;await ctx.trayPrep();assert.equal(calls.length,0);
  S.items[1].missing=true;await ctx.trayPrep();assert.match(calls[0],/未连接/);
  assert.deepEqual(S.tray,['2','1']);
});
