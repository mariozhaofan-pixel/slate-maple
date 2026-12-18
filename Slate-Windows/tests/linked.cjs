'use strict';
// Run node tests/linked.cjs against the generated UI. The source files are
// deliberately synthetic, including the legacy "orig" path that must be ignored.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require('playwright-core');
const cwd = path.resolve(__dirname, '..');
assert.match(fs.readFileSync(path.join(cwd, 'app/main.cjs'), 'utf8'), /SLATE_TEST_HOME/);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'SlateTest-'));
const slash = p => p.replaceAll('\\','/');
const library = path.join(home,'Videos','导演素材库');
const settings = path.join(library,'.director','settings.json');
const index = path.join(library,'.director','index.json');
const legacy = path.join(library,'旧项目','人物','旧稿.png');
const a = path.join(home,'A 文件夹'), b = path.join(home,'B +素材');
const c = path.join(home,'监控 #3');
const first = path.join(a,'嵌套','图 #1.png'), second = path.join(b,'图 #1.png');
const inactive = path.join(c,'原有.png'), fresh = path.join(c,'新增.png');
const read = p => JSON.parse(fs.readFileSync(p,'utf8'));
const write = (p,o) => fs.writeFileSync(p,JSON.stringify(o));
const hash = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const legacyDate = Date.now()-200000;
const items = () => read(index).items;
const lookup = p => items().find(i => i.sourcePath === slash(p));
const errors=[];
let app,page;
function fixture(){
  fs.mkdirSync(path.dirname(index),{recursive:true});
  for (const [i,p] of [first,second,legacy,inactive].entries()){
    fs.mkdirSync(path.dirname(p),{recursive:true});
    const color=['red','blue','yellow','green'][i];
    execFileSync(path.join(cwd,'build/media/ffmpeg.exe'),['-nostdin','-loglevel','error','-f','lavfi','-i','color=c='+color+':s=256x192','-frames:v','1',p],{windowsHide:true,timeout:15000});
  }
  write(index,{v:1,items:[{id:'legacy1',rel:'旧项目/人物/旧稿.png',kind:'image',name:'旧稿.png',
    orig:slash(path.join(a,'并非当前位置.png')),cat:'char',proj:'old',chars:['小林'],label:'旧稿',
    tags:['旧标签'],lock:true,cok:true,offlineBatch:'local-test',desc:'',w:256,h:192,
    created:legacyDate,added:legacyDate,size:fs.statSync(legacy).size,dur:null,thumb:false,st:'rule'}]});
  write(settings,{v:1,ai:false,watch:'',watchSince:0,precise:false,refSeed:1,fixes:[],
    chars:[{id:'person',name:'小林',proj:'old',aka:'',desc:'',refs:['legacy1']}],
    projs:[{id:'old',name:'旧项目',dir:'旧项目',c:'#ff8a5c',desc:''}]});
  write(path.join(home,'.daoyantai.json'),{root:slash(library),watch:'',ai:false});
}
async function start(){
  const env={...process.env,SLATE_TEST_HOME:home,OPENAI_API_KEY:''};
  delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({cwd,args:['.','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],env,timeout:22000});
  page=await app.firstWindow({timeout:16000});
  page.setDefaultTimeout(10500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.context().route(/^https?:/,r=>r.abort());
  assert.equal(path.resolve(await app.evaluate(({app})=>app.getPath('userData'))),path.join(home,'UserData'));
  await page.locator('#navlist [data-v=recent]').click();
  await page.locator('#grid [data-id=legacy1]').waitFor();
  assert.equal(await page.evaluate(async()=>await (await window.claude.use('desktop')).os.homedir()),slash(home));
}
async function close(){
  const done=app.waitForEvent('close',{timeout:18000});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await done; app=page=null;
}
async function waitFor(check,label,limit=18000){
  const until=Date.now()+limit;
  do{
    if(await check())return;
    await delay(180);
  }while(Date.now()<until);
  throw Error(label+' timed out '+JSON.stringify(items().map(i=>[i.name,i.cat,i.st,i.missing,i.err])));
}
async function openSettings(){
  if(!await page.locator('#modal [data-s=source-add]').isVisible()){
    await page.keyboard.press('Control+,');
    await page.locator('[data-s=source-add]').waitFor();
  }
}
async function finish(reopens=false){
  // Committing a folder choice is asynchronous. Wait for the settings
  // panel to return before attempting to close it on busy machines.
  if(reopens)await page.locator('#modal [data-s=source-add]').waitFor({state:'visible'});
  if(await page.locator('#modal [data-s=source-add]').isVisible()){
    await page.locator('#modal [data-m=ok]').click();
    await page.locator('#modal').waitFor({state:'hidden'});
  }
}
async function refresh(){
  await openSettings();
  await page.locator('[data-s=rescan]').click();
  await finish();
  await delay(550);
}
async function add(dirs,choice){
  await app.evaluate(({dialog},filePaths)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths});},dirs);
  await openSettings();
  await page.locator('[data-s=source-add]').click();
  await page.locator('#link-'+choice).click();
  await finish(true);
}
async function sourceList(){
  return page.evaluate(()=>window.slate.sources.list());
}
async function card(id){
  await page.locator('#navlist [data-v=recent]').click();
  await page.locator('#grid [data-id="'+id+'"]').click();
  await page.locator('#drawer.open').waitFor();
}
async function dismiss(){
  await page.keyboard.press('Escape');
  await page.locator('#drawer.open').waitFor({state:'detached'});
}
async function run(){
  fixture();
  const before=[legacy,first,second,inactive].map(hash);
  await start();
  await card('legacy1');
  await page.waitForFunction(()=>document.querySelector('#pv img')?.naturalWidth===256);
  await dismiss();
  await add([a,b],'all');
  await waitFor(()=>items().length===3&&lookup(first)?.st==='rule'&&lookup(second)?.st==='rule','nested same-name files');
  assert.equal((await sourceList()).length,2);
  const id=lookup(first).id,other=lookup(second).id;
  assert.notEqual(id,other);
  await card(id);
  await page.locator('#drawer [data-cat=scene]').click();
  await page.locator('#drawer [data-proj=old]').click();
  await page.locator('#f-tags').fill('实景、校验');
  await page.locator('#f-tags').dispatchEvent('change');
  await dismiss();
  await waitFor(()=>lookup(first)?.cat==='scene'&&lookup(first)?.proj==='old'&&lookup(first).tags.includes('实景'),'saved virtual edits');
  await add([c],'new');
  await waitFor(async()=> (await sourceList()).length===3,'third source');
  assert.ok((await sourceList()).find(s=>s.path===slash(c)).since>0);
  assert(!lookup(inactive));
  assert.deepEqual([legacy,first,second,inactive].map(hash),before);
  await close();
  await start();
  assert.equal((await sourceList()).length,3);
  await card(id);
  await page.waitForFunction(()=>document.querySelector('#pv img')?.naturalWidth===256);
  await dismiss();
  const changed=path.join(a,'嵌套','更名.png');
  fs.renameSync(first,changed);
  await refresh();
  await waitFor(()=>lookup(changed)?.id===id,'source rename preserving ID');
  assert.equal(lookup(changed).cat,'scene');
  assert.deepEqual(lookup(changed).tags,['实景','校验']);
  assert.equal(lookup(changed).proj,'old');
  console.log('PASS: authorized recursive folders, duplicate names, legacy file, virtual editing, persisted reads, rename');
  // Exercise automatic monitoring without forcing a scan.
  const newData=fs.readFileSync(inactive);
  fs.writeFileSync(fresh,newData,{flag:'wx'});
  await waitFor(()=>lookup(fresh)?.st==='rule','automatic new file detection',32000);
  assert(!lookup(inactive),'older file in new-only folder must not be enrolled');
  const away=path.join(home,'offline');
  fs.renameSync(second,away);
  await refresh();
  await waitFor(()=>lookup(second)?.missing===true,'missing state');
  fs.renameSync(away,second);
  await refresh();
  await waitFor(()=>lookup(second)?.id===other&&!lookup(second).missing,'file reconnected');
  await card(other);
  await page.locator('#drawer [data-d=trash]').click();
  await page.locator('#modal [data-m=ok]').click();
  await waitFor(()=>!lookup(second),'unlinked');
  await refresh();
  assert.equal(hash(second),before[2]);
  assert(!lookup(second),'unlinked file revived');
  await openSettings();
  await page.locator('[data-s=source-remove][data-path="'+slash(a)+'"]').click();
  await page.locator('#modal [data-m=ok]').click();
  await finish(true);
  await waitFor(async()=>!lookup(changed)&&(await sourceList()).length===2,'source revocation');
  await close();
  await start();
  await refresh();
  assert.equal((await sourceList()).length,2);
  assert.deepEqual(items().map(i=>i.id).sort(),['legacy1',lookup(fresh).id].sort());
  assert.equal(await page.evaluate(async p=>{try{await (await window.claude.use('desktop')).fs.readFile(p);return true;}catch{return false;}},slash(changed)),false);
  await close();
  assert.deepEqual([legacy,changed,second,inactive].map(hash),before);
  assert.deepEqual(fs.readFileSync(fresh),newData);
  assert.deepEqual(fs.readdirSync(library).filter(n=>n!=='.director'),['旧项目']);
  assert.deepEqual(fs.readdirSync(path.dirname(changed)),['更名.png']);
  assert.deepEqual(fs.readdirSync(b),['图 #1.png']);
  assert.deepEqual(fs.readdirSync(c).sort(),['原有.png','新增.png'].sort());
  assert.equal(items().find(x=>x.id==='legacy1').tags[0],'旧标签');
  assert.deepEqual(read(settings).chars.find(c=>c.id==='person').refs,['legacy1']);
  assert.deepEqual(errors,[]);
  console.log('PASS: automatic monitoring, existing exclusions, disconnection, revocation, index-only removal, no original changed');
}
run().catch(async err=>{
  console.error(err.stack?.slice(0,820),errors);
  if(page&&!page.isClosed())console.error(await page.locator('body').innerText({timeout:1200}).then(s=>s.slice(-540)).catch(()=>'no DOM'));
  process.exitCode=1;
}).finally(async()=>{
  if(app)await app.close().catch(()=>{});
  if(path.dirname(home)===path.resolve(os.tmpdir())&&fs.realpathSync(home)===home&&/^SlateTest-[a-zA-Z0-9]{6}$/.test(path.basename(home)))
    fs.rmSync(home,{recursive:true,force:true,maxRetries:4,retryDelay:250});
});
