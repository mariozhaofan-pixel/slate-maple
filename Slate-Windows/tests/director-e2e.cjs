'use strict';
// One isolated Windows app run. No external services, no real catalog or file moves.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const { _electron }=require('playwright-core');
const cwd=path.resolve(__dirname,'..'),home=fs.mkdtempSync(path.join(os.tmpdir(),'SlateTest-'));
const base=path.join(home,'电影工作区','北站'),library=path.join(home,'Videos','导演素材库'),md=path.join(library,'.director');
const json=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const put=(p,s)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s)};
const write=(p,s)=>put(p,JSON.stringify(s));
const items=()=>json(path.join(md,'index.json')).items;
const settings=()=>json(path.join(md,'settings.json'));
const file=n=>path.join(base,n);
const d={schema:'slate.director/1',id:'de76be14-eb9b-44cb-9afd-189e910634d7',name:'北站',aliases:['旧站'],
  paths:{script:'剧本',prompt:'提示词',handoff:'接续'},entries:[{path:'散稿.md',type:'shot',episode:2,segment:9,status:'草案'}]};
write(file('00_导演项目.json'),d);
put(file('00_总目录索引.md'),'# 《北站》总目录索引');
put(file('剧本/第01-02集_剧本.md'),'# 正文\n电影剧本\n<img src=x onerror=alert(1)>');
put(file('接续/第02集_接续.md'),'下一场');
put(file('提示词/第02集_第09段.md'),'# 正向提示词\n夜戏');
put(file('散稿.md'),'一份不规则的旧稿');
put(file('别片/00_总目录索引.md'),'# 《潮汐》总目录索引');
put(file('别片/提示词/第03段.markdown'),'# 独立项目');
put(file('制作台账/_缓存/抽帧/test/frame_001.jpg'),'not an asset');
write(path.join(home,'.daoyantai.json'),{root:library.replaceAll('\\','/'),watch:'',ai:false});
write(path.join(md,'settings.json'),{v:1,ai:false,chars:[],projs:[],refSeed:1,fixes:[]});
write(path.join(md,'index.json'),{v:1,items:[]});
let app,page;
const errors=[];
async function open(){
  const env={...process.env,SLATE_TEST_HOME:home,OPENAI_API_KEY:''};
  delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({cwd,args:['.','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],env,timeout:20000});
  page=await app.firstWindow({timeout:18000});page.on('pageerror',e=>errors.push(e.message));
  await page.context().route(/^https?:/,r=>r.abort());
  page.setDefaultTimeout(8000);
  await page.locator('#navlist [data-v=recent]').click();
}
async function end(){
  if(!app)return;
  const closed=app.waitForEvent('close',{timeout:18000});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await closed;app=null;
}
(async()=>{
  try{
    await open();
    await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]})},base);
    await page.locator('#impb').click();await page.locator('#pop [data-i=director]').click();
    await page.locator('#director-confirm').click();
    await page.locator('#director-bar [data-scope=doc]').click();
    await page.locator('#director-types [data-type=script]').click();
    await page.locator('#director-bar [data-part=episode]').selectOption('2');
    await page.locator('#grid .card').first().waitFor();
    assert.equal(await page.locator('#grid .card').count(),1);
    assert.equal(items().length,7);assert.equal(settings().projs.length,2);
    const project=n=>settings().projs.find(p=>p.name===n).id;
    assert.equal(items().filter(i=>i.proj===project('北站')).length,5);
    assert.equal(items().filter(i=>i.proj===project('潮汐')).length,2);
    const old=items().find(i=>i.name==='散稿.md');
    assert.equal(old.director.type,'shot');assert.equal(old.director.segment,9);
    assert(items().every(i=>i.st==='rule'&&i.offlineBatch==='folder-initial'&&!i.linkedProbe));
    await page.locator('#grid .card').first().click();
    await page.locator('#pv [data-read]').click();
    assert.match(await page.locator('#director-reader textarea').inputValue(),/<img/);
    assert.equal(await page.locator('#director-reader img').count(),0);
    await page.keyboard.press('Escape');
    await page.locator('#f-director').selectOption('handoff');
    await page.waitForFunction(()=>!document.querySelector('#grid .card'));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+,');
    await page.locator('[data-s=source-recycle]').waitFor();
    assert.equal(await page.locator('[data-s=source-recycle]').first().getAttribute('aria-pressed'),'false');
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1})});
    await page.locator('[data-s=source-recycle]').first().click();
    await page.locator('[data-s=source-recycle][aria-pressed=true]').waitFor();
    await page.keyboard.press('Escape');
    await end();
    const edit=items().find(i=>i.name.includes('剧本'));
    assert(edit.director.manual);assert.equal(edit.director.type,'handoff');
    d.entries[0].type='ledger';d.entries[0].status='已核对';write(file('00_导演项目.json'),d);
    await open();await page.locator('#navlist [data-v=doc]').click();
    await page.locator('#director-types [data-type=ledger]').click();
    await page.locator('#grid .card').first().waitFor();
    await end();
    assert.equal(items().find(i=>i.id===old.id).director.type,'ledger');
    assert.equal(items().find(i=>i.id===edit.id).director.type,'handoff');
    assert.equal(items().length,7);assert.equal(settings().projs.length,2);
    assert(fs.existsSync(file('制作台账/_缓存/抽帧/test/frame_001.jpg')));
    assert.deepEqual(errors,[]);
    console.log('Director import, nested project, local Markdown, episode ranges, editing, native consent, restart and manifest refresh passed');
  }catch(e){
    console.error(e,errors);
    if(page&&!page.isClosed())console.error((await page.locator('body').innerText()).slice(-430));
    process.exitCode=1;
  }finally{
    if(app)await app.close().catch(()=>{});
    if(!process.exitCode&&path.dirname(home)===os.tmpdir()&&path.basename(home).startsWith('SlateTest-'))fs.rmSync(home,{recursive:true,force:true,maxRetries:3});
    else if(process.exitCode)console.error(home);
  }
})();
