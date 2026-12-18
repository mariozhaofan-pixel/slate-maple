'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createFiles}=require('../app/files.cjs');

function fixture(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'Slate-files-')).replaceAll('\\','/');
  const home=base+'/用户', lib=home+'/Videos/导演素材库', userData=home+'/AppData/Slate';
  const selected=base+'/新 目录🎬';
  for(const p of [home,userData,selected]) fs.mkdirSync(p,{recursive:true});
  const calls=[];
  const shell={
    async trashItem(p) {calls.push(['trash',p]);},
    async openPath(p) {calls.push(['open',p]); return '';},
    showItemInFolder(p) {calls.push(['show',p]);}
  };
  const make=()=>createFiles({home,defaultLibrary:lib,userData,shell});
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  return {home,lib,userData,calls,host:shell,base,selected,make,...make()};
}

test('fresh library, normalized stubs, byte reads, atomic metadata and cache replacement',async t=>{
  const {fs:f,home,lib,check,calls}=fixture(t);
  const m=lib+'/.director', pointer=home+'/.daoyantai.json';
  assert.equal(await f.exists(pointer),false);
  for(const p of [m+'/thumbs',m+'/tmp/a']) await f.mkdir(p,{recursive:true});
  for(const p of [pointer,m+'/index.json',m+'/settings.json']) {
    for(let i=1;i<=2;i++) {
      const data=JSON.stringify({root:lib,i});
      await f.writeFile(p+'.tmp',data,'utf8');
      await f.rename(p+'.tmp',p);
      assert.equal(await f.readFile(p,'utf-8'),data);
    }
  }
  const png=m+'/thumbs/a.png';
  await f.writeFile(png,new Uint8Array([1,2]));
  await f.writeFile(m+'/tmp/a/参考.mp4.png',new Uint8Array([3,4,5]));
  await f.rename(m+'/tmp/a/参考.mp4.png',png);
  assert.deepEqual(await f.readFile(png),new Uint8Array([3,4,5]));
  assert.equal(await f.readFile(png,'base64'),'AwQF');
  await f.rm(m+'/tmp/a',{recursive:true,force:true});
  assert.equal(await f.exists(m+'/tmp/a'),false);
  assert.equal(calls.length,0);
  assert.equal(check(path.normalize(png)),png);
  assert.equal(await f.realpath(png),png);
  const s=await f.lstat(png);
  assert.ok(s.isFile && !s.isDirectory && !s.isSymbolicLink && s.mtimeMs>0 && s.birthtimeMs>0 && s.ctimeMs>0);
  assert.equal(s.size,3);
  assert.deepEqual(await f.readdir(m+'/thumbs'),[{name:'a.png',isDirectory:false,isFile:true,isSymbolicLink:false}]);
  await assert.rejects(f.readFile(lib+'/no.jpg'),{code:'ENOENT'});
});

const denied={code:'EACCES'};
test('legacy pointer ignores watch, backup, export, switch requires library picker',async t=>{
  const {fs:f,grant,home,make,selected,base,check,setSources,library,lib}=fixture(t);
  const ptr=home+'/.daoyantai.json', watch=base+'/监控', other=base+'/原图';
  fs.mkdirSync(watch);fs.mkdirSync(other);
  fs.writeFileSync(ptr,JSON.stringify({root:selected,watch}));
  const fresh=make();
  assert.equal(fresh.library(),selected);
  assert.throws(()=>fresh.check(watch),denied);
  assert.throws(()=>fresh.check(lib),denied);
  assert.equal(fresh.check(selected),selected);
  assert.throws(()=>fresh.check(other),denied);
  await f.copyFile(ptr,ptr+'.bak-'+Date.now());
  grant(selected);
  await f.writeFile(ptr+'.tmp',JSON.stringify({root:selected,watch:''}));
  await assert.rejects(f.rename(ptr+'.tmp',ptr),denied);
  grant(selected,'library');
  setSources([{path:watch,kind:'folder'}]);
  await f.rename(ptr+'.tmp',ptr);
  assert.equal(library(),selected);
  assert.throws(()=>check(watch),denied);
  await f.mkdir(selected+'/.director',{recursive:true});
  for(const name of ['Slate 名單.json','Slate 名单-2.json']) {
    const roster=home+'/Downloads/'+name;
    await f.writeFile(roster,'{}');
    await assert.rejects(f.writeFile(roster,'[]'),{code:'EEXIST'});
  }
  assert.throws(()=>check(home+'/Downloads/其他.json'),denied);
});

test('legacy library, source folders, file grants, and temporary paths stay read-only',async t=>{
  const {fs:f,lib,grant,selected,setSources,shell,base,calls}=fixture(t);
  const dir=selected+'/测试长路径'.repeat(45);
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(lib,{recursive:true});
  const source=dir+'/中文🎬 #01.mp4', original=lib+'/旧图.png', single=base+'/单个.jpg',tmp=base+'/拖入.png';
  for(const p of [original,source,single,tmp])fs.writeFileSync(p,'unchanged');
  setSources([{path:selected,kind:'folder'},{path:single,kind:'file'}]);
  grant(tmp);
  for(const p of [original,source,single,tmp]) {
    assert.equal(await f.readFile(p,'utf8'),'unchanged');
    assert.ok((await f.stat(p)).isFile);
    await assert.rejects(f.writeFile(p,'oops'),denied);
    await assert.rejects(f.writeFile(p+'.new','oops'),denied);
    await assert.rejects(f.appendFile(p,'oops'),denied);
    await assert.rejects(f.rm(p,{force:true}),denied);
    await assert.rejects(f.rmdir(p),denied);
    await assert.rejects(f.copyFile(p,p+'.copy'),denied);
    await assert.rejects(f.rename(p,p+'.moved'),denied);
    await assert.rejects(f.rename(p,p.toUpperCase()),denied);
    await assert.rejects(shell.trashItem(p),denied);
    assert.equal(fs.readFileSync(p,'utf8'),'unchanged');
  }
  for(const p of [lib,selected,dir,lib+'/_收件匣',lib+'/_上傳順序']) {
    await assert.rejects(f.mkdir(p,{recursive:true}),denied);
    await assert.rejects(f.rm(p,{recursive:true,force:true}),denied);
    await assert.rejects(f.rmdir(p),denied);
  }
  assert.equal(calls.length,0);
  await shell.openPath(single);
  await shell.showItemInFolder(source);
  assert.deepEqual(calls.map(c=>c[0]),['open','show']);
  setSources([]);
  for(const p of [source,single,tmp])await assert.rejects(f.readFile(p),denied);
  assert.equal(await f.readFile(original,'utf8'),'unchanged');
});

test('reject overlap, directory junction, device names, ADS, scripts and credential paths',async t=>{
  const {fs:f,lib,home,selected,userData,check,grant,shell,calls,validateSource,setSources}=fixture(t);
  fs.mkdirSync(lib,{recursive:true});
  for(const p of [home,path.parse(home).root,userData,userData+'/x',home+'/AppData',lib,lib+'/imgs',home+'/Videos'])
    assert.throws(()=>validateSource(p,true),denied);
  for(const p of [home+'/x',lib+'X/a',lib+'/../x',lib+'/nul.txt',lib+'/a.txt:stream',lib+'/bad.','//server/share/file','C:local','/etc/passwd'])
    assert.throws(()=>check(p),/^(?:Error: )?(EACCES|EINVAL):/);
  fs.symlinkSync(selected,lib+'/jump','junction');
  fs.symlinkSync(userData,selected+'/jump','junction');
  assert.throws(()=>grant(lib+'/jump'),denied);
  assert.throws(()=>validateSource(selected+'/jump/not-found',true),denied);
  assert.throws(()=>setSources([{path:selected+'/jump',kind:'folder'}]),denied);
  setSources([{path:selected,kind:'folder'}]);
  await assert.rejects(f.readFile(lib+'/jump/foo.txt'),denied);
  await assert.rejects(f.readFile(selected+'/jump/openai.json'),denied);
  const blocked=lib+'/oops.cmd';
  fs.writeFileSync(blocked,'@rem mock');
  await assert.rejects(shell.openPath(blocked),denied);
  assert.equal(calls.length,0);
});

test('offline sources can recover, temporary grants expire and siblings are not granted',async t=>{
  const {fs:f,base,selected,validateSource,setSources,grant,check}=fixture(t);
  const file=selected+'/a.jpg',dir=base+'/离线目录';
  assert.throws(()=>validateSource(dir),{code:'ENOENT'});
  assert.equal(validateSource(dir,true),dir);
  assert.equal(validateSource(path.normalize(selected)),selected);
  grant(selected);
  assert.equal(check(file),file);
  setSources([{path:file,kind:'file'},{path:dir,kind:'folder'}]);
  assert.throws(()=>check(selected+'/a2.jpg'),denied);
  assert.equal(await f.exists(file),false);
  fs.writeFileSync(file,'photo');
  fs.mkdirSync(dir);fs.writeFileSync(dir+'/a.jpg','pic');
  assert.equal(await f.readFile(file,'utf8'),'photo');
  assert.equal(await f.readFile(dir+'/a.jpg','utf8'),'pic');
  assert.throws(()=>setSources([{path:file,kind:'folder'}]),denied);
  assert.throws(()=>setSources([{path:dir,kind:'file'}]),denied);
  assert.throws(()=>setSources([{path:selected,kind:'never'}]),{code:'EINVAL'});
  assert.equal(check(file),file);
});

test('restrict metadata, deny hard links, never delete stale unknown files',async t=>{
  const {fs:f,lib,home}=fixture(t);
  const m=lib+'/.director',tmp=m+'/tmp/thumb',png=m+'/thumbs/x.png';
  await f.mkdir(m+'/thumbs',{recursive:true});
  await f.mkdir(tmp,{recursive:true});
  const asset=lib+'/original.png';fs.writeFileSync(asset,'original');
  for(const p of [m+'/private.json',m+'/index.json',m+'/settings.json',m+'/tmp/other.exe',tmp+'/copy.mp4',home+'/.daoyantai.json']){
    await assert.rejects(f.writeFile(p,'no'),denied);
    await assert.rejects(f.rm(p,{force:true,recursive:true}),denied);
  }
  const unknown=tmp+'/keep.jpg';fs.writeFileSync(unknown,'keep');
  await assert.rejects(f.rm(tmp,{recursive:true,force:true}),denied);
  assert.equal(fs.readFileSync(unknown,'utf8'),'keep');
  fs.linkSync(asset,png);
  await assert.rejects(f.writeFile(png,'no'),denied);
  assert.equal(fs.readFileSync(asset,'utf8'),'original');
  await assert.rejects(f.copyFile(asset,m+'/settings.json.tmp'),denied);
});

test('migrated flat watch grants only direct supported media, including enumeration',async t=>{
  const {fs:f,selected,setSources,check}=fixture(t);
  const p=n=>selected+'/'+n;
  for(const d of ['sub','fake.jpeg'])fs.mkdirSync(p(d));
  for(const n of ['direct.PNG','movie.mp4','sub/x.png','y.txt','.hidden.png','busy.part.jpg','data.json','fake.jpeg/x.png'])
    fs.writeFileSync(p(n),'unchanged');
  const watch={kind:'folder',path:selected,legacy:true};
  setSources([watch]);
  assert.equal(check(selected),selected);
  assert.equal(await f.readFile(p('direct.PNG'),'utf8'),'unchanged');
  assert.deepEqual((await f.readdir(selected)).map(e=>e.name).sort(),['direct.PNG','movie.mp4']);
  for(const n of ['sub','sub/x.png','y.txt','data.json','.hidden.png','busy.part.jpg','fake.jpeg','fake.jpeg/x.png'])
    assert.throws(()=>check(p(n)),denied);
  await assert.rejects(f.readdir(p('sub')),denied);
  await assert.rejects(f.readdir(p('fake.jpeg')),denied);
  setSources([watch,{kind:'file',path:p('y.txt')}]);
  assert.equal(check(p('y.txt')),p('y.txt'));
  setSources([{...watch,legacy:false}]);
  assert.equal(check(p('sub/x.png')),p('sub/x.png'));
  assert.equal(check(p('y.txt')),p('y.txt'));
  setSources([]);
  assert.throws(()=>check(p('direct.PNG')),denied);
});
