'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const transform=require('../tools/cast-search.cjs');
let html=fs.readFileSync(path.resolve(__dirname,'../original/Slate-原始碼/index.html'),'utf8').replaceAll('\r\n','\n');
for (const stage of ['workflow','ui','offline-guard','link-sync','link-rules','virtual-library','sources-ui']) {
  html=require('../tools/'+stage+'.cjs')(html);
}
html=transform(html);
const code=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function section(a,b){
  const i=code.indexOf(a),j=code.indexOf(b,i);
  assert(i>=0&&j>i,a);
  return code.slice(i,j);
}
function fixture(){
  const S={proj:'all',view:'recent',sort:'created',set:{
    projs:[{id:'p',name:'带我看星星',aka:'夜航x纸上星河；ZSXH'},{id:'q',name:'溯光小队'}],
    chars:[{id:'j',name:'贾思敏',aka:'Jasmin、英 名 /女一, 女生|小贾',proj:''},{id:'a',name:'阿志',proj:'p'}],
    fixes:[],refSeed:1
  },items:[['p','clip','贾思敏'],['q','char','贾思敏'],['p','char','贾思敏'],['p','clip','阿志']]
    .map(([proj,cat,person],id)=>({id,proj,cat,chars:[person],tags:['测试'],name:'素材'+id,created:id}))};
  const rail={querySelectorAll:()=>[]};
  const ctx={S,CAT:{clip:{name:'生成片段'}},byId:id=>S.items[id],projOf:id=>S.set.projs.find(p=>p.id===id),
    safe:x=>x,PAL:['#123456'],REF_MAX:4,$:()=>rail,icon:()=>'',refsOf:c=>c.refs,esc:x=>x};
  vm.runInNewContext(section('function inProj(','function counts(')+section('function renderRail(','function cardHTML(')
    +section('function cleanSet(','async function chooseLibrary('),ctx);
  ctx.cleanSet();
  return {S,rail,ctx,ids:q=>{S.q=q;return Array.from(ctx.visible(),v=>v.id)}};
}
test('local search keeps project aliases at boot, indexes tagged images and video without modifying items',()=>{
  new vm.Script(code);
  assert.equal(transform(html),html);
  const {S,ids}=fixture();
  const before=JSON.stringify(S);
  for (const alias of ['JASMIN','jasMin','英 名','女一','女生','小贾','贾思敏']) assert.deepEqual(ids(alias),[2,1,0]);
  assert.deepEqual(ids('夜航X纸上星河'),[3,2,0]);
  assert.deepEqual(ids('ZSXH JASMIN'),[2,0]);
  assert.deepEqual(ids('阿志 生成片段'),[3]);
  assert.deepEqual(ids('素材1'),[1]);
  delete S.q;
  assert.equal(JSON.stringify(S),before);
  assert.equal(Object.hasOwn(S.set.projs[1],'aka'),false);
  S.set.chars[0].aka='新别名';
  assert.deepEqual(ids('Jasmin'),[]);
  assert.deepEqual(ids('新别名'),[2,1,0]);
});
test('shared cast remains selectable inside each project, independent of AI hit list',()=>{
  const {S,ids,ctx,rail}=fixture();
  S.proj='p';
  assert.deepEqual(ids('Jasmin'),[2,0]);
  S.view='char';S.char='贾思敏';
  for(const [proj,id] of [['p',2],['q',1]]){
    S.proj=proj;
    ctx.renderRail();
    assert.match(rail.innerHTML,/data-ch="贾思敏"/);
    assert.deepEqual(ids('Jasmin'),[id]);
  }
  S.aiHits=[3];
  assert.deepEqual(ids('Jasmin'),[3]);
});
