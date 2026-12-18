'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createCleanup,parse,validate}=require('../app/cleanup.cjs');
const {prepareBin,regular,sha256}=require('../app/windows-bin.cjs');
const row={path:'制作台账/_缓存/视频拼图/02/sheet_0001.jpg',kind:'sheet',grid:[4,6],source:'生成片段/02.mp4',sha256:'c'.repeat(64),sourceSha256:'a'.repeat(64)};
test('rejects untrusted paths, protected assets, fake flags and malformed receipts',()=>{
  assert(validate(row));
  assert(validate({...row,path:'制作台账/_缓存/视频拼图/抽查/all1.jpg',grid:[12,15]}));
  const legacy={...row,kind:'frame',path:'制作台账/_缓存/抽帧/01/frame_001.jpg'};
  delete legacy.grid;
  assert(!validate(legacy));
  assert.deepEqual(parse(JSON.stringify({schema:'slate.cache/1',entries:[legacy,row]})),[row]);
  for(const partial of [{source:'../out.mov'},{source:row.path},{source:'C:/out.mov'},{kind:'toString'},
    {path:'制作台账/_缓存/视频拼图/验收/sheet_001.jpg'},{path:'制作台账/_缓存/视频拼图/../sheet_001.jpg'},
    {path:'制作台账/_缓存/视频拼图/cover.jpg'},{sha256:'TEST'},{grid:undefined},{grid:[1,4]},{grid:[3,1000]},{grid:[4,4.5]},
    {kind:['sheet']},{source:'音频/对白.wav'},{path:'制作台账/_缓存/视频拼图/07/frame_0001.jpg'},{path:'成片/01.mp4'}])assert(!validate({...row,...partial}));
  assert.deepEqual(parse(JSON.stringify({schema:'slate.cache/1',entries:[row,row]})),[]);
});
test('requires a real grant, matching independent source, no references and 72 hours of stability',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'SlateRecycling-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const lib=path.join(root,'library'),folder=path.join(root,'film');
  const put=(s,data)=>{const p=path.join(folder,s);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,data);return p};
  const cached={kind:'cache',source:row.source,path:'制作台账/_缓存/工具/02/check_0001.peak'};
  const source=put(row.source,'HIGH RES VIDEO'),first=put(cached.path,'one'),second=put(cached.path.replace('0001','0002'),'two');
  const index=put('00_总目录索引.md','# 电影\n采用 [证据](check_0001.peak)');
  const a={...cached,sha256:await sha256(first),sourceSha256:await sha256(source)};
  const b={...a,path:cached.path.replace('0001','0002'),sha256:await sha256(second)};
  const manifest=put('制作台账/_缓存/清单.json',JSON.stringify({schema:'slate.cache/1',entries:[a,b]}));
  const grant={kind:'folder',path:folder,createdAt:1,legacy:false,autoRecycle:false,online:true};
  const calls=[];
  let clock=Date.now();
  const engine=()=>createCleanup({dir:root,files:{library:()=>lib,check:p=>p},sources:{
      list:async()=>[grant],scan:async()=>({entries:[source,index,manifest,first,second].map(p=>({p,root:folder}))})},
    now:()=>clock,openBin:async()=>({send:async(p,st,c,verify)=>{await verify();calls.push(p)}})});
  await engine().scan();grant.autoRecycle=true;await engine().scan();assert.equal(calls.length,0);
  clock+=73*3600000;
  const ok=await engine().scan();assert.equal(ok.recycled,1);assert.deepEqual(calls,[second]);
  fs.writeFileSync(source,'changed');await engine().scan();assert.equal(calls.length,1);
  fs.writeFileSync(source,'HIGH RES VIDEO');put('剪辑.drp','opaque');
  await engine().scan();assert.equal(calls.length,1);
});
test('if Windows supplies no recycle receipt, preserve original bytes via the temporary hard link', {skip:process.platform!=='win32'},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'SlateBin-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const target=path.join(dir,'sample.jpg');fs.writeFileSync(target,'abc');
  const log=await prepareBin({dir,drive:dir[0].toUpperCase(),library:dir,check:p=>p,roomProvider:async()=>({bin:dir,room:1e6}),
    trashItem:async p=>fs.renameSync(p,path.join(dir,'synthetic-trash'))});
  const expected=await regular(target);
  await assert.rejects(log.send(target,expected,{original:path.join(dir,'file.mp4'),sha256:'a',sourceSha256:'b'},async()=>{}),/回收站/);
  assert.equal(fs.readFileSync(target,'utf8'),'abc');
});

const ffmpeg=path.resolve(__dirname,'../build/media/ffmpeg.exe');
test('a correctly named single frame and a legacy sequence stay even in the opted-in cache', {skip:!fs.existsSync(ffmpeg)},async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'SlateGrid-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  function put(rel,data){
    const file=path.join(folder,rel);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);return file;
  }
  const source=put(row.source,'studio original'),index=put('00_总目录索引.md','# Project');
  const single=put(row.path,''),grid=put(row.path.replace('0001','0002'),'');
  const legacy=put('制作台账/_缓存/抽帧/原片/f_001.png','a single frame');
  for(const [file,multi] of [[single,false],[grid,true]]){
    const w=320,h=240,pixels=Buffer.alloc(w*h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)pixels[y*w+x]=multi?((Math.floor(x/80)+Math.floor(y/40))%2)*195+30:x*.6+25;
    require('child_process').execFileSync(ffmpeg,['-loglevel','error','-f','rawvideo','-pix_fmt','gray','-s','320x240','-i','pipe:0','-frames:v','1','-y',file],{input:pixels,windowsHide:true});
  }
  const entries=[];
  for(const p of [single,grid,legacy]){
    const r={...row,path:path.relative(folder,p).split(path.sep).join('/'),sha256:await sha256(p),sourceSha256:await sha256(source)};
    if(p===legacy){r.kind='frame';delete r.grid}
    entries.push(r);
  }
  const manifest=put('制作台账/_缓存/清单.json',JSON.stringify({schema:'slate.cache/1',entries}));
  const grant={kind:'folder',path:folder,createdAt:7,autoRecycle:true,online:true},calls=[];
  const engine=createCleanup({dir:folder,ffmpeg,files:{library:()=>path.join(folder,'library'),check:p=>p},
    sources:{list:async()=>[grant],scan:async()=>({entries:[source,index,manifest].map(p=>({p,root:folder}))})},
    now:()=>Date.now()+73*3600000,openBin:async()=>({send:async(p,st,c,verify)=>{await verify();calls.push(p)}})});
  const result=await engine.scan();
  assert.deepEqual(calls,[grid]);assert.equal(result.recycled,1);
});