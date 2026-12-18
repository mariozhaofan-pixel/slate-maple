'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const patch = require('../tools/video-action.cjs');
let html = fs.readFileSync(path.join(__dirname,'../original/Slate-原始碼/index.html'),'utf8')
  .replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
for (const name of ['workflow','ui','offline-guard','link-sync','link-rules','virtual-library',
  'sources-ui','cast-search','cast-context','route-tasks']) {
  html = require('../tools/'+name+'.cjs')(html);
}
const source = patch(html);
const section = (a,b) => source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('injects native and fallback actions once, script parses',()=>{
  assert.throws(()=>patch(source));
  assert.equal(source.split("label:'分析视频内容…'").length,3);
  new vm.Script(source.match(/<script>([\s\S]*?)<\/script>/)[1]);
});

function fixture(overrides = {}) {
  const it = {id:1,kind:'video',name:'<test>',sourcePath:'C:/test.mp4',desc:'手写',tags:['旧'],proj:'p',chars:['人'],...overrides};
  const modal = {hidden:true,querySelector:()=>({focus(){}}),set innerHTML(v){
    if(this.firstChild)this.firstChild.isConnected=false;
    this.firstChild={isConnected:!!v};this.html=v;
  }};
  const grid = {};
  const state = {it,modal,dialogs:[],calls:[],saves:0,flushed:false,answers:[true,true],
    result:{description:'<img>推镜',tags:['旧','新','新']}};
  const ai = {
    get:async()=>({hasKey:{openai:!state.noKey}}),
    video:async(...args)=>{
      state.calls.push([...args,state.flushed]);
      if(state.error)throw {code:state.error};
      state.during?.();
      return state.result;
    }
  };
  const ctx = {S:{sel:new Set(),tray:[],set:{ai:false},desk:{Menu:{popup:async rows=>{state.rows=rows}}}},
    window:{claude:{ai}},Q:{list:[]},AIMSG:{bad_json:'json'},byId:()=>it,pathOf:i=>i.sourcePath,
    $:s=>s==='#grid'?grid:s==='#modal'?modal:{style:{},focus(){}},
    flushLibrary:async()=>{state.flushed=true},toast:m=>{state.msg=m},save:()=>state.saves++,refresh(){}};
  vm.runInNewContext([
    section('const esc=s=>','\n'),section('const canSendItem =','\n'),
    section('function closeModal()', 'function displayPath('),
    section('let videoRunning =','function cardMenu('),
    section("$('#grid').oncontextmenu=",'.catch(()=>{})};')+'.catch(()=>{})};'
  ].join('\n'),ctx);
  const box=ctx.confirmBox;
  ctx.confirmBox=(...args)=>{
    const p=box(...args);
    state.dialogs.push(modal.html);
    modal.onclick({target:{closest:()=>({dataset:{m:state.answers.shift()?'ok':'no'}})}});
    return p;
  };
  grid.oncontextmenu({target:{closest:()=>({dataset:{id:1}})},preventDefault(){}});
  state.action=state.rows.find(r=>r.label==='分析视频内容…')?.click;
  state.settings=ctx.S.set;
  return state;
}
test('single video only, explicit one-off consent and escaped review, idempotent append',async()=>{
  for(const opts of [{kind:'image'},{localOnly:true},{missing:true},{linkRemoved:true},{bad:true}])
    assert.equal(fixture(opts).action,undefined);
  const f=fixture();
  await Promise.all([f.action(),f.action()]);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][0],f.it.sourcePath);
  assert.ok(f.calls[0][2]);
  assert.doesNotMatch(f.calls[0][1],/test.mp4/);
  assert.match(f.dialogs[0],/缩略图.*Astra.*最多提取 24 帧.*最多请求 4 次.*原片.*声音.*按量计费.*重复发送已有画面.*可能重复计费/s);
  assert.match(f.dialogs[1],/&lt;img&gt;/);
  assert.equal(f.settings.ai,false);
  f.answers=[true,true];
  await f.action();
  assert.equal(f.saves,1);
  assert.equal(f.it.desc,'手写\n<img>推镜');
  assert.deepEqual(f.it.tags,['旧','新']);
  assert.equal(f.it.proj,'p');
  assert.deepEqual(f.it.chars,['人']);
});
test('no analysis on cancellation or missing key, no append after refusal, errors or revoked access',async()=>{
  for(const opts of [{answers:[false]},{noKey:true},{answers:[true,false]},{error:'EACCES'},
    {error:'video_limit'},{error:'video_changed'},{error:'http_403'},
    {result:{description:'ok',tags:[{}]}},{revoke:true}]){
    const f=Object.assign(fixture(),opts);
    const expected=f.noKey || !f.answers[0] ? 0 : 1;
    if(f.revoke)f.during=()=>{f.it.linkRemoved=true};
    await f.action();
    assert.equal(f.calls.length,expected);
    assert.equal(f.saves,0);
    if(f.error==='EACCES')assert.match(f.msg,/授权/);
    if(f.error==='http_403')assert.match(f.msg,/权限/);
    if(f.error==='video_changed')assert.match(f.msg,/原件已变化/);
    assert.equal(f.it.desc,'手写');
    assert.ok(f.modal.hidden);
  }
});
