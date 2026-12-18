'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const transform=require('../tools/cast-context.cjs');
const raw=fs.readFileSync(path.resolve(__dirname,'../original/Slate-原始碼/index.html'),'utf8').replace(/\r\n/g,'\n');
const doc=transform(['workflow','ui','offline-guard','link-sync','link-rules','virtual-library','sources-ui','cast-search'].reduce((h,n)=>require('../tools/'+n+'.cjs')(h),raw));
const slice=(a,b)=>{const i=doc.indexOf(a),j=doc.indexOf(b,i+1);assert.ok(i>=0&&j>i,a);return doc.slice(i,j)};
const code=[slice('const confirmed=it','function syncRefs'),slice('const SHEET=','async function reidentify'),
 slice('/* Slate project hints v1 */','function noteFix('),slice('function linkTokens(','function ruleOnly(')].join('\n');
function fixture(){
 const prompts=[],drawn=[];
 const chars=[{name:'贾思敏',aka:'Jasmin',refs:['j']},{name:'阿志',aka:'哥哥、男主',proj:'a',refs:['z']},
   {name:'异剧角色',aka:'哥哥',proj:'b',refs:['d']},{name:'阿野',proj:'a',refs:[]}];
 const S={set:{chars,projs:[{id:'a',name:'带我看星星',aka:'夜航x纸上星河'},{id:'b',name:'剧乙'}],fixes:[]},
  sample:{limits:async()=>({images:{maxCount:4}}),json:async p=>{prompts.push(p);
   return p.includes('角色对照表')?{matches:[{name:'JASMIN',conf:.95},{name:'哥哥',conf:.9},{name:'异剧角色',conf:1},{name:'阿野',conf:1}]}:
    {chars:['JASMIN','异剧角色','阿志'],proj:'剧乙',conf:.95,cat:'clip',people:2}}}};
 const it={kind:'video',sourcePath:'D:/private/夜航x纸上星河/JASMIN转横屏.mp4',sourceRoot:'D:/private',
   orig:'D:\\private\\夜航x纸上星河\\JASMIN转横屏.mp4',name:'JASMIN转横屏.mp4',chars:[],proj:'other'};
 const api=vm.runInNewContext(code+'\n;({classify,textAsk,matchChar,matchProj,applyAI,identify})',{
  S,inferProj:()=>{},projOf:id=>S.set.projs.find(p=>p.id===id),baseOf:p=>p.split('/').pop(),SURE:.85,REF_MAX:4,
  byId:id=>id,canSendItem:()=>true,thumbBlob:async()=>1,bigBlob:async()=>1,
  refBitmap:async id=>{drawn.push(id);return id==='z'?null:{width:1,height:1}},
  document:{createElement:()=>({getContext:()=>({fillRect(){},drawImage(){},fillText(){}}),toBlob:cb=>cb(1)})}});
 return {it,api,S,prompts,drawn};
}
test('cast context compiles after search, keeps original automatic and local-only guards',()=>{
 new vm.Script(doc.match(/<script>([\s\S]*?)<\/script>/)[1]);
 assert.equal(transform(doc),doc);
 assert.ok(doc.includes('const mayAutoIdentify = it => canSendItem(it) && !it.offlineBatch;'));
 assert.ok(doc.includes('const canSendItem = it => !!it && !it.localOnly'));
});
test('local project overrides model, shared aliases work, unmatched references are suggestions',async()=>{
 const {api,it,prompts,drawn}=fixture();
 await api.classify(it);
 assert.equal(it.proj,'a');
 assert.deepEqual([...it.chars],['贾思敏']);
 assert.deepEqual([...it.sug],['阿志','阿野']);
 assert.deepEqual(drawn.sort(),['j','z']);
 await api.textAsk(it);
 assert.equal(prompts.length,3);
 for(const p of prompts)assert.doesNotMatch(p,/private|异剧角色/);
 for(const p of [prompts[0],prompts[2]])assert.match(p,/已确定项目为「带我看星星」。本机索引提示角色「贾思敏」/);
});
test('ambiguous names, partial matches, titles and manual locks',()=>{
 const {it,api}=fixture();
 assert.equal(api.matchChar('哥哥'),null);
 assert.equal(api.matchChar('男主'),null);
 assert.equal(api.matchChar('志'),null);
 assert.equal(api.matchChar('jASMin'),'贾思敏');
 assert.equal(api.matchProj('夜航X纸上星河'),'a');
 const retry={...it,sourcePath:'D:/private/x.mp4',name:'x.mp4',proj:'a'};
 api.applyAI(retry,{proj:'剧乙',chars:['异剧角色']});assert.equal(retry.proj,'b');
 Object.assign(it,{lock:true,cok:true,chars:['异剧角色'],proj:'b',cat:'final'});
 api.applyAI(it,{proj:'带我看星星',chars:['阿志'],cat:'clip'});
 assert.equal(it.proj,'b');assert.deepEqual(it.chars,['异剧角色']);assert.equal(it.cat,'final');
});
test('visual confidence and text fallback',async()=>{
 const {it,api,S}=fixture();
 S.sample.json=async()=>({matches:[{name:'Jasmin',conf:.83},{name:'阿野',conf:.2}]});
 await api.identify(it,4,['贾思敏']);
 assert.deepEqual([...it.chars],[]);assert.deepEqual([...it.sug],['贾思敏']);
 S.sample.limits=async()=>null;
 await api.classify(it);assert.deepEqual([...it.chars],[]);assert.deepEqual([...it.sug],['贾思敏']);
});
