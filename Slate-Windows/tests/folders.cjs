'use strict';
// Exercise the actual Windows storage bridge. Only native folder picking and
// the switch-library confirmation are substituted for non-interactive testing.
const { _electron } = require('playwright-core');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'SlateTest-'));
const storage=path.join(home,'本地库 02');
const folder=path.join(home,'收件 01');
const file=path.join(folder,'例子 #001.txt');
const content='Slate 工作流回归测试';
fs.mkdirSync(storage);fs.mkdirSync(folder);fs.writeFileSync(file,content);
const pointer=()=>JSON.parse(fs.readFileSync(path.join(home,'.daoyantai.json'),'utf8'));
(async()=>{
  const instance=await _electron.launch({args:['.','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],cwd:root,env:{...process.env,SLATE_TEST_HOME:home,OPENAI_API_KEY:''}});
  try{
    const win=await instance.firstWindow();
    await win.context().route(/^https?:/,r=>r.abort());
    win.setDefaultTimeout(8500);
    await win.locator('#home-files').waitFor();
    assert.equal(await win.evaluate(async()=>await (await window.claude.use('desktop')).os.homedir()),home.replaceAll('\\','/'));
    const select=async dir=>instance.evaluate(({dialog},dir)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});
    },dir);
    await select(storage);
    await win.locator('#home-ai').click();
    await win.evaluate(()=>{window.confirm=()=>true;});
    const reloaded=win.waitForEvent('domcontentloaded');
    await win.locator('[data-s=winroot]').click();
    await reloaded;
    await win.locator('#home-imp').waitFor();
    assert.equal(pointer().root,storage.replaceAll('\\','/'));
    assert.equal(pointer().ai,false);
    assert(!pointer().watch);
    await select(folder);
    await win.locator('#home-imp').click();
    await win.locator('#link-cancel').click();
    assert.equal(fs.readFileSync(file,'utf8'),content);
    assert.deepEqual(await win.evaluate(()=>window.slate.sources.list()),[]);
    await win.locator('#home-imp').click();
    await win.locator('#link-all').click();
    await win.waitForFunction(()=>document.querySelectorAll('[data-v=recent]').length>0);
    const index=path.join(storage,'.director/index.json');
    for(let i=0;i<90;i++) {
      if(fs.existsSync(index) && JSON.parse(fs.readFileSync(index,'utf8')).items.length===1)break;
      await new Promise(r=>setTimeout(r,100));
    }
    const item=JSON.parse(fs.readFileSync(index,'utf8')).items[0];
    assert.equal(path.resolve(item.sourcePath),file);
    assert.equal(fs.readFileSync(file,'utf8'),content);
    assert.deepEqual(fs.readdirSync(storage).filter(x=>x!=='.director'),[]);
    const allowed=await win.evaluate(()=>window.slate.sources.list());
    assert.equal(allowed.length,1);
    assert.equal(path.resolve(allowed[0].path),folder);
    assert.equal(allowed[0].since,0);
    const read=await win.evaluate(async p=>(await window.claude.use('desktop')).fs.readFile(p,'utf8'),item.sourcePath);
    assert.equal(read,content);
    console.log('PASS: library switch, cancellation, read-only folder permissions and original file contents');
  } finally {await instance.close();}
})().catch(e=>{console.error(e.message.slice(0,350));process.exitCode=1;}).finally(()=>{
  if(fs.realpathSync(home)===home && path.dirname(home)===path.resolve(os.tmpdir()) && /^SlateTest-[a-zA-Z0-9]{6}$/.test(path.basename(home)))
    fs.rmSync(home,{recursive:true,force:true,maxRetries:4,retryDelay:200});
});
