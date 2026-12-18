'use strict';
// Only invoke the real, locally prepared, unpackaged app with a fresh home.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {_electron}=require('playwright-core');
const cwd=path.resolve(__dirname,'..'),out=path.join(cwd,'build','maple-check');
assert.match(fs.readFileSync(path.join(cwd,'app','main.cjs'),'utf8'),/SLATE_TEST_HOME/);
fs.mkdirSync(out,{recursive:true});
const home=fs.mkdtempSync(path.join(out,'SlateTest-'));
const env={...process.env,TEMP:out,TMP:out,SLATE_TEST_HOME:home,OPENAI_API_KEY:'',PYTHONDONTWRITEBYTECODE:'1'};
delete env.ELECTRON_RUN_AS_NODE;
const output='D:/MAPLE声音索引/混音';
function inventory(){
 return ['自选','对照'].flatMap(dir=>fs.readdirSync(path.join(output,dir),{withFileTypes:true}).map(d=>path.join(output,dir,d.name)));
}
const before=new Set(inventory());
let app,p;
const errors=[];
async function shot(name){
 await p.waitForTimeout(480);
 await p.screenshot({path:path.join(out,name+'.jpg'),quality:93,timeout:6500});
}
async function listen(label,previous=''){
 await p.waitForFunction(old=>{
  const a=document.querySelector('#mp-audio');
  return a?.error||a?.currentSrc&&a.currentSrc!==old&&a.currentTime>.03&&a.readyState>=2;
 },previous);
 const result=await p.locator('#mp-audio').evaluate(a=>({src:a.currentSrc,duration:a.duration,error:a.error?.message,time:a.currentTime}));
 assert(!result.error,result.error);assert.match(result.src,/^slate-media:\/\/maple\//);
 console.log(label,result.duration,result.time);
 return result.src;
}
async function run(){
 app=await _electron.launch({cwd,env,timeout:25000,args:['.','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND','--mute-audio']});
 p=await app.firstWindow({timeout:18000});
 const actual=await app.evaluate(({app})=>app.getPath('userData'));
 assert.equal(path.resolve(actual).toLowerCase(),path.join(home,'UserData').toLowerCase());
 await p.context().route(/^https?:/,r=>r.abort());
 p.setDefaultTimeout(12000);
 p.on('pageerror',e=>errors.push(e.message));
 await p.waitForLoadState('domcontentloaded');
 assert.equal(await p.evaluate(()=>window.slate.defaultLibrary()),path.join(home,'Videos','导演素材库').replaceAll('\\','/'));
 await p.waitForSelector('#home-files');
 console.log('isolated home ready');
 await p.click('#mp-nav');await p.waitForSelector('[data-tab=premium]');
 await p.click('[data-tab=premium]');
 await p.waitForFunction(()=>document.querySelector('#mp-count')?.innerText.includes('383'));
 await p.selectOption('[data-filter=role]','Braam');
 await p.waitForFunction(()=>document.querySelector('#grid')?.getAttribute('aria-busy')==='false');
 console.log('premium Braam',await p.innerText('#mp-count'));
 await p.click('#grid .card');await listen('candidate');
 await shot('01-sound');
 await p.click('[data-mp=close]');
 await p.click('[data-tab=combos]');
 await p.waitForFunction(()=>document.querySelectorAll('#grid .card').length===7);
 await p.locator('#grid .card').nth(2).click();
 let src=await listen('combo');
 await p.locator('[data-mp=omit]').first().click();
 src=await listen('omit',src);
 await p.locator('[data-mp=solo]').first().click();
 await listen('solo',src);
 await shot('02-combo');
 await p.click('[data-mp=close]');await p.click('[data-tab=premium]');
 for(const term of ['Clash 70','Clash 13']){
  await p.fill('#q',term);await p.press('#q','Enter');
  const row=p.locator('#grid .card').filter({has:p.getByText(term+'.wav',{exact:true})}).first();
  await row.waitFor();await row.locator('.add').click();
 }
 await p.click('[data-mp=mix]');
 for(const [i,gain,delay]of [[0,-5,.22],[1,-6,.28]]){
  const tr=p.locator('[data-track]').nth(i);
  await tr.locator('input[type=range]').fill(String(gain));
  await tr.locator('input[type=number]').fill(String(delay));
 }
 await p.click('[data-mp=render]');await p.waitForSelector('[data-mpd=tracks]');
 await listen('custom mix');await shot('03-mix');
 await p.click('[data-mp=back]');
 await p.waitForSelector('#home-files');
 assert.equal(await p.locator('#mp-audio').count(),0);
 assert.equal(await p.inputValue('#q'),'');
 assert(!await p.isVisible('#bulk'));
 await p.click('[data-v=audio]');
 assert(!await p.locator('#panel.mp').count());
 assert.equal(await p.locator('#grid .card').count(),0);
 await shot('04-return');
 assert.deepEqual(errors,[]);
 console.log('PASS: premium search, actual playback, full/solo/omit, custom mix, restore');
}
(async()=>{
 try{await run()}
 catch(e){
  console.error(e.message,errors);
  if(p&&!p.isClosed()){
   console.error((await p.locator('body').innerText({timeout:2500})).slice(-540));
   await shot('failure').catch(()=>{});
  }
  process.exitCode=1;
 }finally{
  if(app)await app.close().catch(e=>{console.error(e.message);process.exitCode=1});
  console.log('new outputs',inventory().filter(x=>!before.has(x)));
  if(path.dirname(home)===out&&path.basename(home).startsWith('SlateTest-')&&fs.realpathSync(home)===home)
   fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 }
})().catch(e=>{console.error(e);process.exitCode=1});
