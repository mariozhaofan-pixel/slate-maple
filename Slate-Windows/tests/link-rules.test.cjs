'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'),vm=require('node:vm');
const rules=require('../tools/link-rules.cjs');
const raw=fs.readFileSync(path.resolve(__dirname,'../original/Slate-原始碼/index.html'),'utf8').replace(/\r\n/g,'\n');
const linked=['workflow','ui','offline-guard','link-sync'].reduce((h,n)=>require('../tools/'+n+'.cjs')(h),raw);
const doc=rules(linked);
const from=doc.indexOf('function inferLinkedMetadata(');
const script=doc.slice(from,doc.indexOf('\n',doc.indexOf('function ruleOnly(it)',from)));
const S={set:{
  projs:[{name:'阿辉',id:'a'},{name:'五菱工程',id:'w'}],
  chars:[{name:'阿红',aka:'红皇后、RedQueen',proj:'a',refs:[]},{name:'顾卓',proj:'w',aka:'顾哥'},{name:'男主'},{name:'新角色'}]
}};
const run=vm.runInNewContext(script+'\nruleOnly',{S});
function classify(name,extra={}){
 const it={name:name.split('/').pop(),sourcePath:'D:/assets/'+name,sourceRoot:'D:/assets',cat:'inbox',proj:null,kind:'image',chars:[],tags:[],st:'new',...extra};
 run(it);
 return JSON.parse(JSON.stringify(it));
}
test('bundle compiles after all required guards and local rules are idempotent',()=>{
 assert.equal(doc,rules(doc));
 new vm.Script(doc.match(/<script>([\s\S]*?)<\/script>/)[1]);
 assert.ok(doc.includes("it.offlineBatch='folder-initial'"));
});
test('recognizes projects, names, aliases, episodes and precise categories on initial indexing',()=>{
 const row=classify('阿辉/角色板/C02 阿红｜第八集 (1).png',{offlineBatch:'folder-initial'});
 assert.equal(row.cat,'char');assert.equal(row.proj,'a');assert.equal(row.st,'rule');
 assert.deepEqual(row.chars,['阿红']);assert.ok(row.tags.includes('第八集'));
 assert.ok(!row.lock&&!row.cok);assert.deepEqual(S.set.chars[0].refs,[]);
 assert.equal(classify('RedQueen.png').proj,'a');
 assert.equal(classify('五菱工程/道具/面包车三视图.png').cat,'ref');
 assert.equal(classify('场景/河边.jpg').cat,'scene');
 assert.equal(classify('阿辉/角色板/阿红_海报.png').cat,'ref');
 assert.equal(classify('阿辉/片段.mp4',{kind:'video',dur:22}).cat,'clip');
});
test('no substring, unrelated parent, generic, ambiguous project or crossed actor binding',()=>{
 for(const file of ['大阿红店.png','新角色.png','男主.png','普通.png','三视图.png']){
  const it=classify(file);assert.equal(it.cat,'inbox');assert.equal(it.proj,null);
 }
 assert.equal(classify('阿辉/五菱工程/角色板/阿红.png').proj,'other');
 assert.deepEqual(classify('五菱工程/人物/阿红.png').chars,[]);
 assert.equal(classify('阿辉/a.jpg',{sourceRoot:'D:/assets/阿辉/a.jpg'}).proj,null);
});
test('legacy entries and confirmation flags are not rebound; source-only metadata',()=>{
 for(const extra of [{sourcePath:null},{lock:true},{cok:true},{localOnly:true},{offlineBatch:'local-20261215'},{tags:['手动']}]) {
  const it=classify('阿辉/阿红.png',extra);assert.deepEqual(it.chars,[]);assert.equal(it.proj,null);
 }
 assert.equal(classify('阿辉/阿红.png',{st:'err'}).st,'err');
});

const videoRules=vm.runInNewContext(script+'\n({linkGuess,ruleOnly})',{S:{set:{
 projs:[{name:'带我看星星',id:'b',dir:'观星存档',aka:'夜航x纸上星河、双人组'},
        {name:'溯光小队',id:'t',aka:'你好小队,双人组'},{name:'山寺',id:'m'}],
 chars:[{name:'贾思敏',aka:'Jasmin',proj:''},{name:'阿志',aka:'男主、AZ',proj:'b'},
        {name:'陆沉舟',aka:'男主、AZ',proj:'t'},{name:'山寺',proj:''}]
}}});
function video(file,extra={}) {
 const it={name:file.split('/').pop(),sourcePath:'D:/assets/'+file,sourceRoot:'D:/assets',
   cat:'inbox',proj:null,kind:'video',chars:[],tags:[],st:'new',dur:30,...extra};
 videoRules.ruleOnly(it);
 return JSON.parse(JSON.stringify(it));
}
test('videos recognize aliases, shared actors, project names and folders without locking AI',()=>{
 for(const folder of ['带我看星星','夜航X纸上星河','观星存档']){
  const it=video(folder+'/A1+·+JASMIN转横屏+阿志+v1.mp4',{offlineBatch:'folder-initial'});
  assert.deepEqual(it.chars,['贾思敏','阿志']);assert.equal(it.proj,'b');assert.equal(it.cat,'clip');
  assert.equal(it.offlineBatch,'folder-initial');assert.ok(!it.lock&&!it.cok);
 }
 const t=video('你好小队_Jasmin_阿志.mp4',{dur:44});
 assert.deepEqual(t.chars,['贾思敏']);assert.equal(t.proj,'t');assert.equal(t.cat,'final');
 assert.equal(video('阿志.mp4').proj,'b');
 assert.equal(video('Jasmin.mp4').proj,'other');
 assert.deepEqual(video('山寺/片尾.mp4').chars,[]);
});
test('ambiguous aliases, broad labels and conflicting names cannot force a role',()=>{
 for(const file of ['AZ.mp4','男主.mp4','带我看星星/男主.mp4','双人组/AZ.mp4',
    '带我看星星/溯光小队/AZ.mp4','阿志_陆沉舟.mp4','notJasmin.mp4']){
   assert.deepEqual(video(file).chars,[],file);
 }
 assert.deepEqual(video('带我看星星/AZ.mp4').chars,['阿志']);
 assert.deepEqual(video('溯光小队/AZ.mp4').chars,['陆沉舟']);
 assert.equal(video('双人组/AZ.mp4').proj,'other');
});
test('AI hint is read-only and local inference respects prior edits and batches',()=>{
 const item=Object.freeze({sourcePath:'D:/assets/带我看星星/Jasmin.mp4',name:'Jasmin.mp4',sourceRoot:'D:/assets'});
 const guess=it=>JSON.parse(JSON.stringify(videoRules.linkGuess(it)));
 assert.deepEqual(guess(item),{project:'b',chars:['贾思敏'],explicit:true});
 assert.deepEqual(guess({...item,sourceRoot:item.sourcePath}),{project:null,chars:['贾思敏'],explicit:false});
 assert.deepEqual(guess({name:item.name}),{project:null,chars:[],explicit:false});
 for(const extra of [{lock:true},{cok:true},{offlineBatch:'local-20261215'},{sourcePath:null},{localOnly:true}]){
  const row=video('带我看星星/Jasmin.mp4',extra);
  assert.deepEqual(row.chars,[]);assert.notEqual(row.proj,'b');
 }
});
