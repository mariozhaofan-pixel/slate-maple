'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {createFiles}=require('../app/files.cjs');
const {createSources}=require('../app/sources.cjs');
const norm=p=>p.replaceAll('\\','/');
function fixture(t){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'SlateSrc-'));
  t.after(()=>{
    if(path.dirname(fs.realpathSync(tmp))===fs.realpathSync(os.tmpdir())&&/^SlateSrc-\w+$/.test(path.basename(tmp))) fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4});
  });
  const folder=(...names)=>{const p=norm(path.join(tmp,...names));fs.mkdirSync(p,{recursive:true});return p;};
  const file=(p,v='source')=>{fs.writeFileSync(p,v);return p;};
  const home=folder('home'),dir=folder('private'),lib=folder('library'),source=folder('素材 & 空格'),nested=folder('素材 & 空格','分组'),outside=folder('unselected');
  const dialog={showOpenDialog:async()=>({filePaths:[source],canceled:false})};
  const make=({shell={},...opts}={})=>{
    const files=createFiles({home,userData:dir,defaultLibrary:lib,shell});
    return {files,s:createSources({dir,home,dialog,getWindow:()=>null,files,...opts})};
  };
  const editManifest=fn=>{
    const p=path.join(dir,fs.readdirSync(dir).find(n=>/^sources-.*\.json$/.test(n)));
    const data=JSON.parse(fs.readFileSync(p,'utf8'));
    fn(data.sources);fs.writeFileSync(p,JSON.stringify(data));
  };
  return {home,dir,lib,source,nested,outside,folder,file,make,tmp,editManifest};
}
test('only trusted picks and drops, no duplicate entries, read-only grants survive restart and can be revoked',async t=>{
  const {make,source,nested,outside,file,lib,dir,home}=fixture(t);
  const {files,s}=make();
  const a=file(source+'/同名.png'),b=file(nested+'/同名.png'),c=file(outside+'/散文件.jpg');
  file(outside+'/private.jpg');file(source+'/.secret.png');file(source+'/~$tmp.doc');file(source+'/bad.png.crdownload');file(source+'/tmp.part.mp4');
  await s.init();
  await assert.rejects(s.add([source]),{code:'EACCES'});
  assert.deepEqual(s.acceptDrop([lib,home,dir]),[]);
  assert.deepEqual(await s.pick(),[source]);
  assert.equal(files.check(a),a);
  const granted=await s.add([source]);
  assert.equal(granted[0].since,0);
  assert.ok(granted[0].createdAt);
  s.acceptDrop([nested,c]);await s.add([nested,c]);
  assert.equal((await s.list()).length,3);
  assert.throws(()=>files.check(outside+'/private.jpg'),{code:'EACCES'});
  const {entries}=await s.scan();
  assert.deepEqual(entries.map(e=>e.p).sort(),[a,b,c].sort());
  assert.equal(entries.find(e=>e.p===b).root,nested);
  assert.ok(entries[0].identity);
  await assert.rejects(files.fs.rename(a,c),{code:'EACCES'});
  await assert.rejects(files.fs.rm(a),{code:'EACCES'});
  const restart=make();assert.equal((await restart.s.init()).length,3);
  assert.equal(restart.files.check(c),c);
  await restart.s.remove(source);
  assert.throws(()=>restart.files.check(a),{code:'EACCES'});
  assert.equal(restart.files.check(b),b);
  await restart.s.remove(c);
  assert.throws(()=>restart.files.check(c),{code:'EACCES'});
  assert.equal(fs.readFileSync(c,'utf8'),'source');
  assert.equal((await make().s.init()).length,1);
});
test('migration preserves old nonrecursive media-only scope; switching catalogs or revoking does not replay old grants',async t=>{
  const {make,file,source,nested,home,folder}=fixture(t);
  const p=file(source+'/shot.mp4');file(source+'/notes.md');file(nested+'/sub.mp4');
  const opts={legacyWatch:{path:source,since:12345}};
  const {s,files}=make(opts);const legacy=await s.init();
  assert.equal(legacy[0].since,12345);assert.equal(legacy[0].legacy,true);
  assert.deepEqual((await s.scan()).entries.map(e=>e.p),[p]);
  await s.add(await s.pick(),true);assert.equal((await s.scan()).entries.length,3);
  const second=files.grant(folder('second'),'library');
  await files.fs.writeFile(home+'/.daoyantai.json.tmp',JSON.stringify({root:second,watch:''}));
  await files.fs.rename(home+'/.daoyantai.json.tmp',home+'/.daoyantai.json');
  assert.deepEqual(await s.list(),[]);
  assert.throws(()=>files.check(p),{code:'EACCES'});
  const newer=make();await newer.s.init();await newer.s.add(await newer.s.pick(),false);
  assert.ok((await newer.s.list())[0].since>12345);
  await newer.s.remove(source);
  assert.deepEqual(await make(opts).s.init(),[]);
});
test('automatic recycling is a local opt-in for an exact, non-legacy folder only',async t=>{
  const {make,lib,source,nested,outside,file,folder,editManifest}=fixture(t);
  const single=file(outside+'/单独授权.mp4');
  file(folder('library','.director')+'/settings.json',JSON.stringify({autoRecycle:true,sources:[{path:source,autoRecycle:true}]}));
  const opts={legacyWatch:{path:outside,since:100,autoRecycle:true}};
  const old=make(opts);
  assert.ok(!('autoRecycle' in (await old.s.init())[0]));
  await old.s.add(old.s.acceptDrop([single,source]),false);
  editManifest(records=>{
    for(const r of records)r.autoRecycle=r.path===source?'true':true;
  });
  const {s}=make(opts);
  assert.ok((await s.init()).every(r=>!('autoRecycle' in r)));
  for(const p of [single,outside,nested,lib]){
    await assert.rejects(s.setRecycle(p,true),{code:'EACCES'});
    await assert.rejects(s.setRecycle(p,false),{code:'EACCES'});
  }
  for(const v of ['true',0,1,null,undefined,{}])await assert.rejects(s.setRecycle(source,v),{code:'EINVAL'});
  const before=(await s.list()).find(r=>r.path===source);
  const enabled=await s.setRecycle(path.normalize(source).toUpperCase(),true);
  assert.deepEqual(enabled.filter(r=>r.autoRecycle),[{...before,autoRecycle:true}]);
  enabled.find(r=>r.path===source).autoRecycle=false;
  assert.equal((await s.list()).find(r=>r.path===source).autoRecycle,true);
  const restart=make(opts);
  assert.deepEqual((await restart.s.init()).filter(r=>r.autoRecycle).map(r=>r.path),[source]);
  const off=await restart.s.setRecycle(source,false);
  assert.ok(off.every(r=>!('autoRecycle' in r)));
  editManifest(records=>assert.ok(records.every(r=>!('autoRecycle' in r))));
  await restart.s.setRecycle(source,true);
  const readded=await restart.s.add(await restart.s.pick());
  assert.ok(readded.every(r=>!('autoRecycle' in r)));
  await restart.s.setRecycle(source,true);
  await restart.s.remove(source);
  await assert.rejects(restart.s.setRecycle(source,true),{code:'EACCES'});
  assert.ok((await restart.s.add(await restart.s.pick())).every(r=>!('autoRecycle' in r)));
});
test('recycling preference writes are atomic, preserve pending picks and can be revoked after redirection',async t=>{
  const {make,dir,source,outside,file}=fixture(t),{s,files}=make();
  await s.init();await s.add(await s.pick());
  const manifest=path.join(dir,fs.readdirSync(dir).find(n=>n.startsWith('sources-')));
  const initial=fs.readFileSync(manifest,'utf8');
  const broken=t.mock.method(fs.promises,'rename',async()=>{throw Object.assign(Error('blocked'),{code:'EPERM'});});
  try{await assert.rejects(s.setRecycle(source,true),{code:'EPERM'});}
  finally{broken.mock.restore();}
  assert.equal(fs.readFileSync(manifest,'utf8'),initial);
  assert.deepEqual(fs.readdirSync(dir),[path.basename(manifest)]);
  assert.ok(!('autoRecycle' in (await s.list())[0]));
  const single=file(outside+'/散文件.wav');
  s.acceptDrop([single]);
  await s.setRecycle(source,true);
  assert.equal(files.check(single),single);
  await s.cancel();
  assert.throws(()=>files.check(single),{code:'EACCES'});
  fs.renameSync(source,source+'-moved');
  fs.symlinkSync(outside,source,'junction');
  assert.ok(!('autoRecycle' in (await s.setRecycle(source,false))[0]));
  await assert.rejects(s.setRecycle(source,true),{code:'EACCES'});
  assert.ok(!('autoRecycle' in (await make().s.init())[0]));
});
test('flat Markdown access is local, opt-in, per watch, and persists without expanding other grants',async t=>{
  const {make,file,folder,source,nested,outside,home,editManifest}=fixture(t);
  const video=file(source+'/shot.mp4'),md=file(source+'/第一幕.MD'),index=file(source+'/总索引.MarkDown');
  const blocked=['notes.txt','table.tsv','script.fountain','map.json','sub.ass','sub.vtt','abc.pdf','.secret.md','~临时.md','未完成.part.markdown']
    .map(n=>file(source+'/'+n));
  blocked.push(file(nested+'/二幕.md'),file(nested+'/图.png'),file(outside+'/未授权.md'),folder('素材 & 空格','假文档.md'));
  const opts={legacyWatch:{path:source,since:12345,markdown:true}};
  const old=make(opts);
  await old.s.init();
  assert.deepEqual((await old.s.scan()).entries.map(e=>e.p),[video]);
  for(const flag of [false,'true',1]){
    editManifest(records=>records[0].markdown=flag);
    const fresh=make(opts);await fresh.s.init();
    assert.throws(()=>fresh.files.check(md),{code:'EACCES'});
    assert.deepEqual((await fresh.s.scan()).entries.map(e=>e.p),[video]);
  }
  editManifest(records=>{
    records.push({...records[0],path:outside,markdown:false});
    records[0].markdown=true;
  });
  const {s,files}=make(opts);
  const [watch]=await s.init();
  assert.equal(watch.legacy,true);assert.equal(watch.markdown,true);assert.equal(watch.since,12345);
  const expected=[video,md,index].sort();
  assert.deepEqual((await s.scan()).entries.map(e=>e.p).sort(),expected);
  assert.deepEqual((await files.fs.readdir(source)).map(e=>source+'/'+e.name).sort(),expected);
  for(const p of [md,index]){
    assert.equal(await files.fs.readFile(p,'utf8'),'source');
    await assert.rejects(files.fs.writeFile(p,'change'),{code:'EACCES'});
  }
  for(const p of blocked)assert.throws(()=>files.check(p),{code:'EACCES'},p);
  const single=blocked[1];await s.add(s.acceptDrop([single]));
  const restart=make();await restart.s.init();
  assert.equal(restart.files.check(single),single);assert.equal(restart.files.check(md),md);
  await restart.s.remove(source);
  assert.equal(restart.files.check(single),single);
  assert.throws(()=>restart.files.check(md),{code:'EACCES'});
  files.grant(source,'library');
  await files.fs.writeFile(home+'/.daoyantai.json.tmp',JSON.stringify({root:source,watch:''}));
  await assert.rejects(files.fs.rename(home+'/.daoyantai.json.tmp',home+'/.daoyantai.json'),{code:'EACCES'});
});
test('a recursive parent with a cutoff does not suppress older Markdown allowed by a flat child watch',async t=>{
  const {make,file,nested,source,editManifest}=fixture(t);
  const note=file(nested+'/剧本.md'),image=file(nested+'/剧照.png'),text=file(nested+'/对白.txt');
  await make({legacyWatch:{path:nested,since:5000}}).s.init();
  editManifest(records=>{
    records[0].markdown=true;
    records.push({path:source,kind:'folder',legacy:false,since:100,createdAt:100});
  });
  const {s}=make();await s.init();
  const {entries}=await s.scan();
  assert.equal(entries.length,3);
  assert.equal(entries.find(e=>e.p===note).root,nested);
  for(const p of [image,text])assert.equal(entries.find(e=>e.p===p).root,source);
});
test('normal folder scans, file drops and shell opening support Markdown, scripts, subtitles and TSV',async t=>{
  const {make,file,nested,outside}=fixture(t),opened=[];
  const {s,files}=make({shell:{openPath:async p=>{opened.push(norm(p));return '';}}});
  const extensions=['markdown','FOUNTAIN','Ass','vtt','TsV','prompt','EDL'];
  const docs=extensions.map(ext=>file(nested+'/分镜.'+ext));
  const singles=extensions.map(ext=>file(outside+'/剧本.'+ext));
  const blocked=file(nested+'/fake.md.exe');
  await s.init();await s.add(await s.pick());
  assert.deepEqual(s.acceptDrop([...singles,blocked]),singles);
  await s.add(singles);
  const expected=[...docs,...singles].sort();
  assert.deepEqual((await s.scan()).entries.map(e=>e.p).sort(),expected);
  for(const p of expected)await files.shell.openPath(p);
  await assert.rejects(files.shell.openPath(blocked),{code:'EACCES'});
  assert.deepEqual(opened,expected);
});
test('same-volume rename keeps identity, offline folder stays listed, no junction or metadata traversal',async t=>{
  const {make,source,outside,folder,file}=fixture(t),{s}=make();
  file(folder('素材 & 空格','.director')+'/index.json');
  file(folder('素材 & 空格','node_modules')+'/package.json');
  file(outside+'/external.jpg');const link=source+'/联接';
  fs.symlinkSync(outside,link,'junction');
  const a=file(source+'/one.jpg'),b=source+'/two.jpg';
  await s.init();await s.add(await s.pick());
  const before=await s.scan();assert.equal(before.entries.length,1);
  fs.renameSync(a,b);
  const after=await s.scan();assert.equal(after.entries[0].p,b);assert.equal(after.entries[0].identity,before.entries[0].identity);
  fs.unlinkSync(link);
  fs.renameSync(source,source+'-away');
  assert.equal((await s.list())[0].online,false);
  assert.deepEqual((await s.scan()).offline,[source]);
  fs.renameSync(source+'-away',source);
  assert.equal((await s.list())[0].online,true);
});
function visibilityHelper(tmp){
  let helper=path.resolve(__dirname,'../build/SlateClipboard.exe');
  const cs=path.resolve(__dirname,'../tools/SlateClipboard.cs');
  if(!fs.existsSync(helper)||fs.statSync(helper).mtimeMs<fs.statSync(cs).mtimeMs){
    helper=path.join(tmp,'visibility.exe');
    execFileSync(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/target:exe','/reference:System.Windows.Forms.dll','/out:'+helper,cs],{windowsHide:true});
  }
  return helper;
}
const attr=(p,flag)=>execFileSync(path.join(process.env.SystemRoot,'System32/attrib.exe'),[flag,path.normalize(p)],{windowsHide:true});
test('flat Markdown scans exclude hidden/system files and directory junctions',async t=>{
  const {make,file,source,outside,tmp,editManifest}=fixture(t);
  const opts={visibleHelper:visibilityHelper(tmp),legacyWatch:{path:source,since:1}};
  const visible=file(source+'/公开.md');
  attr(file(source+'/隐藏.markdown'),'+h');attr(file(source+'/系统.md'),'+s');
  file(outside+'/跳转.md');
  fs.symlinkSync(outside,source+'/链接.md','junction');
  await make(opts).s.init();
  editManifest(records=>records[0].markdown=true);
  const {s}=make(opts);await s.init();
  assert.deepEqual((await s.scan()).entries.map(e=>e.p),[visible]);
});
test('Win32 hidden/system attributes, Unicode, batched scanning, and failure is never an empty scan',async t=>{
  const {make,file,folder,source,tmp}=fixture(t);
  const helper=visibilityHelper(tmp);
  const hide=p=>attr(p,'+h');
  const hidden=folder('素材 & 空格','hidden');file(hidden+'/abc.jpg');
  hide(hidden);hide(file(source+'/隐私.png'));
  for(let i=0;i<1050;i++)file(source+'/图 '+i+'.jpg');
  const {s}=make({visibleHelper:helper});
  await s.init();await s.add(await s.pick());
  const start=Date.now();
  const scan=await s.scan();
  t.diagnostic('1050 items scanned in '+(Date.now()-start)+' ms');
  assert.equal(scan.entries.length,1050);assert.equal(scan.errors,0);
  assert.ok(scan.entries.every(e=>e.p.includes('图 ')));
  const broken=make({visibleHelper:path.join(tmp,'missing.exe')});await broken.s.init();
  await assert.rejects(broken.s.scan(),{code:'EIO'});
});
test('cancel withdraws temporary read access and damaged manifests cannot revive the legacy watch',async t=>{
  const {make,source,dir,file,outside}=fixture(t);
  const opts={legacyWatch:{path:outside,since:100}};
  const {s,files}=make(opts);
  const p=file(source+'/abc.jpg'),q=file(outside+'/old.png');
  await s.init();const paths=await s.pick();
  assert.equal(files.check(p),p);
  await s.cancel();
  assert.equal(files.check(q),q);
  assert.throws(()=>files.check(p),{code:'EACCES'});
  await assert.rejects(s.add(paths),{code:'EACCES'});
  const manifest=path.join(dir,fs.readdirSync(dir).find(p=>p.startsWith('sources-')));
  fs.writeFileSync(manifest,'{"v":');
  const fresh=make(opts);
  assert.deepEqual(await fresh.s.init(),[]);
  assert.throws(()=>fresh.files.check(q),{code:'EACCES'});
  await assert.rejects(fresh.s.list(),{code:'EIO'});
  await assert.rejects(fresh.s.scan(),{code:'EIO'});
  assert.equal(fs.readFileSync(manifest,'utf8'),'{"v":');
});
