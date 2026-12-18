'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const main=fs.readFileSync(path.join(__dirname,'../app/main.cjs'),'utf8');

function mock(){
  const root='D:/Library',clip='D:/Linked/a.mp4',legacy='D:/Library/b.mov';
  const items=[{kind:'video',sourcePath:clip},{kind:'video',rel:'b.mov'}];
  const grants=[{path:'D:/Linked',kind:'folder',online:true}];
  const state={items,grants,clip,legacy,opens:0,reads:0};
  const modules={
    electron:{app:{isPackaged:true,setName(){},setAppUserModelId(){},getPath:()=>root,
      setPath(){},requestSingleInstanceLock:()=>false,quit(){}},protocol:{registerSchemesAsPrivileged(){}}},
    'node:path':path.win32,
    'node:fs':{mkdirSync(){},lstatSync:p=>({size:200,isFile:()=>p!==state.dir}),
      promises:{readFile:async()=>JSON.stringify({items})}},
    './video-frames.cjs':{async openVideo(file,opts){
      state.opens++;
      assert.equal(opts.ffmpeg,'C:\\Resources\\media\\ffmpeg.exe');
      assert.equal(opts.ffprobe,'C:\\Resources\\media\\ffprobe.exe');
      if(state.fail)throw state.fail;
      state.file=file;
      return {read:async()=>++state.reads};
    }}
  };
  const context={Buffer,process:{resourcesPath:'C:/Resources'},__dirname:'C:/Resources/app',
    require:id=>modules[id]||{},deps:{
      files:{library:()=>root,check:p=>{if(p===state.denied)throw Error('private');return p;}},
      sources:{list:async()=>grants},
      ai:{video:async(prompt,source)=>{
        state.beforeRead?.();
        const count=await source.read({});
        await state.afterRead?.(source);
        return {prompt,count};
      }}
    }};
  state.call=vm.runInNewContext(main+'\n;({files,sources,ai}=deps); (...args)=>dispatch("ai.video",args)',context);
  return state;
}

test('linked and legacy videos use bundled tools, one job at a time',async()=>{
  const s=mock();
  const first=s.call(s.clip,'one');
  await assert.rejects(s.call(s.clip,'two'),{code:'video_busy'});
  assert.deepEqual(await first,{prompt:'one',count:1});
  assert.equal(s.file,s.clip);
  assert.equal((await s.call(s.legacy,'two')).count,2);
  assert.equal(s.file,s.legacy);
});

test('reject unsupported input, non-catalog, temporary, local-only, directory and denied paths',async()=>{
  const s=mock();
  for(const p of ['https://remote/a.mp4','//remote/a.mp4','D:/Linked/a.jpg',{}])
    await assert.rejects(s.call(p,'x'),{code:'bad_input'});
  for(const args of [[s.clip,''],[s.clip,'x'.repeat(262145)],[s.clip,'x',{}]])
    await assert.rejects(s.call(...args),{code:'bad_input'});
  const denied=p=>assert.rejects(s.call(p,'x'),{code:'EACCES'});
  await denied('D:/Linked/unknown.mp4');
  s.denied=s.clip;await denied(s.clip);
  s.dir=s.legacy;await denied(s.legacy);
  s.denied=null;s.items[0].localOnly=true;await denied(s.clip);
  s.items[0].localOnly=false;s.grants.length=0;await denied(s.clip);
  assert.equal(s.opens,0);
});

test('revocation blocks metadata-only followups and stale final results',async()=>{
  for(const followup of [true,false]){
    const s=mock();
    let blocked=false;
    s.afterRead=async source=>{
      await source.authorize();
      s.grants.length=0;
      if(followup){
        await assert.rejects(source.authorize(),{code:'EACCES'});
        blocked=true;
      }
    };
    await assert.rejects(s.call(s.clip,'x'),{code:'EACCES'});
    assert.equal(blocked,followup);
    assert.equal(s.reads,1);
  }
});

test('revocation stops frame reads and unknown errors are redacted',async()=>{
  const s=mock();
  s.beforeRead=()=>s.grants.length=0;
  await assert.rejects(s.call(s.clip,'x'),{code:'EACCES'});
  assert.equal(s.reads,0);
  s.fail=Object.assign(Error('private'),{code:'sensitive'});
  await assert.rejects(s.call(s.legacy,'x'),{code:'video_error'});
  s.fail.code='VIDEO_CHANGED';
  await assert.rejects(s.call(s.legacy,'x'),{code:'video_changed'});
});
