'use strict';
// Offline regression for project-scoped roles. Only synthetic originals in a temporary home.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {_electron}=require('playwright-core');
const cwd=path.resolve(__dirname,'..');
assert.match(fs.readFileSync(path.join(cwd,'app/main.cjs'),'utf8'),/SLATE_TEST_HOME/);
const home=fs.mkdtempSync(path.join(os.tmpdir(),'SlateTest-'));
const lib=path.join(home,'Videos','导演素材库'),data=path.join(lib,'.director');
const root=path.join(home,'资料'),settings=path.join(data,'settings.json'),index=path.join(data,'index.json');
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const write=(f,v)=>fs.writeFileSync(f,JSON.stringify(v));
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const originals=['夜航x纸上星河/JASMIN_阿志.mp4','溯光小队/贾思敏_角色板.png','溯光小队/陆沉舟_男主.mp4','溯光小队/男主.png'].map(p=>path.join(root,p));
const project=(id,name,aka)=>({id,name,dir:name,aka,c:'#ff8600',desc:''});
const person=(id,name,proj,aka)=>({id,name,proj,aka,refs:[],desc:''});
let app,page;
const errors=[];
function fixture(){
  fs.mkdirSync(data,{recursive:true});
  write(path.join(home,'.daoyantai.json'),{root:lib.replaceAll('\\','/'),watch:'',ai:false});
  write(settings,{v:1,watch:'',watchSince:0,ai:false,precise:false,refSeed:1,fixes:[],
    projs:[project('game','带我看星星','夜航x纸上星河'),project('agents','溯光小队','你好小队')],
    chars:[person('j','贾思敏','','Jasmin,Jasmine'),person('az','阿志','game','男主'),person('l','陆沉舟','agents','')]});
  write(index,{v:1,items:[]});
  for(const [i,f] of originals.entries()){
    fs.mkdirSync(path.dirname(f),{recursive:true});
    const args=f.endsWith('.mp4')?['-t','2','-c:v','libx264']:['-frames:v','1'];
    execFileSync(path.join(cwd,'build/media/ffmpeg.exe'),['-nostdin','-loglevel','error','-f','lavfi','-i',
      'color=c='+['red','green','blue','orange'][i]+':s=256x192',...args,f],{windowsHide:true,timeout:15000});
  }
}
async function launch(){
  const env={...process.env,SLATE_TEST_HOME:home,OPENAI_API_KEY:''};
  delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({cwd,args:['.','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],env,timeout:22000});
  page=await app.firstWindow({timeout:18000});
  await page.context().route(/^https?:/,r=>r.abort());
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.message));
  assert.equal(path.resolve(await app.evaluate(({app})=>app.getPath('userData'))),path.join(home,'UserData'));
  await page.locator('#navlist [data-v=recent]').click();
}
async function quit(){
  const done=app.waitForEvent('close',{timeout:18000});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await done;app=page=null;
}
async function add(){
  await app.evaluate(({dialog},d)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[d]});},root);
  await page.keyboard.press('Control+,');
  await page.locator('[data-s=source-add]').click();
  await page.locator('#link-all').click();
  await delay(300);
  if(await page.locator('#modal [data-s=source-add]').isVisible())await page.locator('#modal [data-m=ok]').click();
  for(let n=0;n<85;n++){
    const a=read(index).items;
    if(a.length===4&&a.every(i=>i.proj&&!i.linkedProbe))return;
    await delay(220);
  }
  throw Error(JSON.stringify(read(index).items.map(i=>[i.name,i.proj,i.cat,i.chars])));
}
function verify(){
  const a=read(index).items;
  assert.equal(a.length,4);
  const rows=originals.map(p=>a.find(i=>i.name===path.basename(p)));
  assert.deepEqual(rows.map(i=>i.proj),['game','agents','agents','agents']);
  assert.deepEqual(rows.map(i=>i.chars.slice().sort()),[['贾思敏','阿志'].sort(),['贾思敏'],['陆沉舟'],[]]);
  assert.equal(read(settings).projs.find(p=>p.id==='game').aka,'夜航x纸上星河');
  assert.equal(read(settings).chars.find(c=>c.name==='贾思敏').aka,'Jasmin,Jasmine');
  return rows;
}
async function query(q,indices){
  const rows=verify(),ids=indices.map(n=>rows[n].id).sort();
  await page.locator('#q').fill(q);
  await delay(280);
  const actual=await page.locator('#grid [data-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.id).sort());
  assert.deepEqual(actual,ids,'query '+q+' expected '+ids+' got '+actual);
}
async function run(){
  fixture();
  const before=originals.map(hash);
  await launch();await add();
  await query('JASMINE',[0,1]);
  await query('你好小队 JaSmIn',[1]);
  await query('带我看星星 阿志',[0]);
  await query('溯光小队 阿志',[]);
  await query('',[0,1,2,3]);
  await page.locator('#navlist [data-v=clip]').click();
  await query('',[0,2]);
  await page.locator('#projs [data-p=game]').click();
  await query('Jasmine',[0]);
  await page.locator('#projs [data-p=agents]').click();
  await query('陆沉舟',[2]);
  console.log('PASS: local image/video role assignment, aliases, project and clip filters');
  await quit();await launch();await query('夜航x纸上星河 JASMINE',[0]);
  await query('贾思敏',[0,1]);await quit();
  verify();assert.deepEqual(originals.map(hash),before);assert.deepEqual(errors,[]);
  console.log('PASS: restart kept project aliases, roles and original file contents');
}
run().catch(e=>{console.error(e.stack,errors);process.exitCode=1;}).finally(async()=>{
  if(app)await app.close().catch(()=>{});
  if(path.dirname(home)===path.resolve(os.tmpdir())&&fs.realpathSync(home)===home&&/^SlateTest-[a-zA-Z0-9]{6}$/.test(path.basename(home)))
    fs.rmSync(home,{recursive:true,force:true,maxRetries:4,retryDelay:250});
});
