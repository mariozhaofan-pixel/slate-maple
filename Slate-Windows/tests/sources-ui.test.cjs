'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
let html=fs.readFileSync(path.resolve(__dirname,'../original/Slate-原始碼/index.html'),'utf8').replaceAll('\r\n','\n');
for(const key of ['workflow','ui','offline-guard','link-sync','virtual-library','sources-ui']){
  html=require('../tools/'+key+'.cjs')(html);
}
const code=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function section(a,b){const i=code.indexOf(a),j=code.indexOf(b,i);assert(i>=0&&j>i,a);return code.slice(i,j)}
test('linked library UI compiles and owns all previous watch controls',()=>{
  new vm.Script(code);
  assert.ok(require('../tools/sources-ui.cjs')(html)===html);
  assert.equal(html.match(/k==='watch'|k==='unwatch'|原文件会被移走|会移动原件|搬进素材库|整理一个文件夹|拖进来的文件会复制一份/)?.[0],undefined);
  for(const id of ['home-files','home-imp','home-ai','source-panel','source-files'])assert.ok(html.includes('id="'+id+'"'));
  for(const id of ['source-rescan','source-remove','source-add','rescan','winroot','rootopen'])assert.ok(html.includes('="'+id+'"'));
  assert.ok(code.includes('pathLabel(pathOf(it),true)'));
  assert.ok(code.includes("it.missing?'<span class=\"tag er\">原件失联"));
});
function settingsView(sourceList,sources={}){
  let refresh,requests=[];
  const panel={innerHTML:'',querySelectorAll:()=>[],querySelector:()=>null};
  const modal={hidden:true,querySelectorAll:()=>[],querySelector:q=>q==='#source-panel'?panel:{scrollTop:0}};
  const env={sourceList,window:{slate:{sources},addEventListener:(ev,fn)=>{if(ev==='slate-sources')refresh=fn}},
    document:{querySelector:q=>q==='#modal #source-panel'?panel:null},
    $:()=>modal,S:{root:'D:/library',set:{projs:[],chars:[],fixes:[]}},
    icon:()=>'',fillAI:()=>{},toast:msg=>requests.push(msg),rescan:async v=>requests.push(v),
    removeSource:async path=>{requests.push(path);modal.hidden=true},
    importFolder:async()=>{requests.push('add');modal.hidden=true}};
  const init=code.match(/const esc=.*?;\n/)[0]+section('function displayPath(', 'async function pickFolder(')+section('function sourceLine(','/* ---------- in-page menu');
  vm.runInNewContext(init+';openSettings()',env);
  const click=(s,path)=>modal.onclick({target:{closest:()=>({dataset:{s,path}})}});
  return {env,modal,panel,click,refresh,requests};
}
test('source view escapes paths, keeps settings handlers and updates only the source panel',async()=>{
  const sourceList=[{kind:'folder',path:'D:/项目/A&B',legacy:true,since:3,online:true},
    {kind:'folder',path:'E:/电影',legacy:false,since:0,online:false},
    {kind:'file',path:"C:/片场/4'6.jpg",online:true}];
  const {modal,panel,click,refresh,requests}=settingsView(sourceList);
  for(const w of ['2 个文件夹','单独授权的文件 · 1 个','仅新增','仅当前层媒体','含子文件夹','全部文件','不可用','D:/项目/A&amp;B','C:/片场/4&#39;6.jpg','启用 AI 识别'])assert.ok(modal.innerHTML.includes(w),w);
  await click('source-add');assert.equal(modal.hidden,false);
  await click('source-remove',sourceList[0].path);assert.equal(modal.hidden,false);
  await click('rescan');assert.deepEqual(requests,['add','D:/项目/A&B',true]);
  sourceList.splice(1,2);
  sourceList[0].markdown='true';refresh();
  assert.match(panel.innerHTML,/仅当前层媒体/);
  assert.doesNotMatch(panel.innerHTML,/媒体和 MD/);
  sourceList[0].markdown=true;refresh();
  assert.match(panel.innerHTML,/媒体仅新增，MD 含已有文件/);
  assert.match(panel.innerHTML,/当前层媒体和 MD/);
  assert.match(panel.innerHTML,/\.md 和 \.markdown/);
  assert.doesNotMatch(panel.innerHTML,/全部文件|仅当前层媒体|旧监控只检查当前层的图片/);
  sourceList[0].since=0;refresh();
  assert.match(panel.innerHTML,/全部文件/);
  assert.doesNotMatch(panel.innerHTML,/仅新增/);
  sourceList.splice(0,3);refresh();
  assert.match(panel.innerHTML,/还未授权文件夹/);
  assert.match(panel.innerHTML,/单独授权的文件 · 0 个/);
  assert.ok(modal.innerHTML.includes('启用 AI 识别'));
});
test('recycling uses only the native result, restricts controls to recursive folders and opens the log',async()=>{
  const folder={kind:'folder',legacy:false,path:"D:/A&B/片'场",online:true};
  const legacy={kind:'folder',legacy:true,markdown:true,path:'E:/旧监控'};
  const file={kind:'file',legacy:false,path:'F:/素材.mov'};
  const list=[legacy,folder,file],calls=[];
  let confirm=false;
  const sources={
    async recycle(path,enabled){
      calls.push([path,enabled]);
      return confirm?list.map(r=>r.path===path?{...r,autoRecycle:enabled}:r):list;
    },
    async recycleLog(){calls.push('log');}
  };
  const {env,modal,panel,click,requests}=settingsView(list,sources);
  assert.equal(modal.innerHTML.match(/data-s="source-recycle"/g).length,1);
  assert.match(modal.innerHTML,/data-s="source-recycle" data-path="D:\/A&amp;B\/片&#39;场" aria-pressed="false"/);
  assert.match(modal.innerHTML,/仅回收已登记的代理视频、多格视频拼图和工具缓存。保留单帧和编号帧。核对原件、72 小时未变化且未发现引用后送到 Windows 回收站，清空后才释放磁盘空间。/);
  assert.match(modal.innerHTML,/查看回收记录/);
  for(const p of [legacy.path,file.path,'D:/未授权'])await click('source-recycle',p);
  assert.deepEqual(calls,[]);
  await click('source-recycle',folder.path);
  assert.match(panel.innerHTML,/自动回收 · 关/);
  confirm=true;
  await click('source-recycle',folder.path);
  assert.equal(env.sourceList[1].autoRecycle,true);
  assert.match(panel.innerHTML,/aria-pressed="true".*自动回收 · 开/);
  await click('source-recycle',folder.path);
  assert.match(panel.innerHTML,/自动回收 · 关/);
  await click('source-recycle-log');
  assert.deepEqual(calls,[[folder.path,true],[folder.path,true],[folder.path,false],'log']);
  sources.recycle=async()=>{throw Error('授权已过期')};
  await click('source-recycle',folder.path);
  assert.deepEqual(requests,['授权已过期']);
  assert.match(panel.innerHTML,/自动回收 · 关/);
});
