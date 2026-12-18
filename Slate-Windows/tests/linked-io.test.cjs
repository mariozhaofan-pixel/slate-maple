'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {previousWatch,exportTray}=require('../app/linked-io.cjs');

function sample(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'Slate-approved-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const dir=name=>fs.mkdirSync(path.join(home,name),{recursive:true})&&path.join(home,name);
  const root=dir('库'),watch=dir('来源'),data=dir('数据'),target=dir('单独导出');
  dir('库/.director');
  const src=path.join(watch,'片段.mp4');
  fs.writeFileSync(src,'original');
  const files={library:()=>root,check:p=>p};
  const ctx={home,data,files,sources:{list:async()=>[{path:watch,kind:'folder'}]},
    dialog:{showOpenDialog:async()=>({filePaths:[target]})}};
  return {home,data,files,root,watch,target,src,ctx};
}
test('只继承指针和同一素材库设置中一致的原监控',t=>{
  const {files,home,root,watch}=sample(t);
  const pointer=path.join(home,'.daoyantai.json');
  const settings=path.join(root,'.director','settings.json');
  fs.writeFileSync(pointer,'\ufeff'+JSON.stringify({root,watch}));
  assert.equal(previousWatch(files,home),null);
  fs.writeFileSync(settings,JSON.stringify({watch:watch+'2',watchSince:50}));
  assert.equal(previousWatch(files,home),null);
  fs.writeFileSync(settings,JSON.stringify({watch,watchSince:50}));
  assert.deepEqual(previousWatch(files,home),{path:watch.replaceAll('\\','/'),since:50});
  fs.writeFileSync(pointer,JSON.stringify({root:root+'2',watch}));
  assert.equal(previousWatch(files,home),null);
});
test('托盘需用户选择，取消不写，重复导出创建独立副本并保留已有文件',{skip:process.platform!=='win32'},async t=>{
  const {src,ctx,target,root,watch,data}=sample(t);
  const rows=[{path:src,name:'01_镜头.mp4'}];
  const old=path.join(target,rows[0].name);
  fs.writeFileSync(old,'old');
  const pick=async x=>exportTray(rows,{...ctx,dialog:{showOpenDialog:async()=>x?{filePaths:[x]}:{canceled:true}}});
  assert.equal((await pick()).count,0);
  for(const blocked of [root,watch,data])await assert.rejects(pick(blocked),/之外/);
  for(const name of ['01_../x.mp4','02_abc.exe','03_ABC.MP4 '])
    await assert.rejects(exportTray([{path:src,name}],ctx),/编号/);
  await assert.rejects(exportTray([...rows,...rows],ctx),/重复/);
  const a=await pick(target),b=await pick(target);
  assert.notEqual(a.dir,b.dir);
  for(const x of [a,b]){
    assert.equal(x.count,1);
    assert.equal(fs.readFileSync(path.join(x.dir,rows[0].name),'utf8'),'original');
  }
  assert.equal(fs.readFileSync(old,'utf8'),'old');
  assert.equal(fs.readFileSync(src,'utf8'),'original');
});
