const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd();
let html=fs.readFileSync('original/Slate-原始碼/index.html','utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
for(const tool of ['workflow','ui','offline-guard','link-sync','link-rules','virtual-library','sources-ui','cast-search','cast-context','win-frame','win-navigation','maple-ui'])html=require(path.join(root,'tools',tool+'.cjs'))(html);
html=html.replace(/<script type="text\/plain" id="drag-helper">[\s\S]*?<\/script>/i,'');
const body=html.match(/<script>([\s\S]*?)<\/script>/)[1];
new vm.Script(body);
assert(body.includes('const mapleView='));

const {chromium}=require('playwright-core');
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
 const p=await browser.newPage({viewport:{width:1440,height:870}}),errors=[];
 p.setDefaultTimeout(3800);
 p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 await p.route('**/*',r=>r.abort());
 await p.setContent(html.replace(/<script>[\s\S]*?<\/script>/,''));
 await p.evaluate(()=>{
  const buf=new ArrayBuffer(48044),v=new DataView(buf),str=(n,t)=>[...t].forEach((s,i)=>v.setUint8(n+i,s.charCodeAt(0)));
  str(0,'RIFF');v.setUint32(4,48036,true);str(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,8000,true);v.setUint32(28,16000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,48000,true);
  const url=URL.createObjectURL(new Blob([buf],{type:'audio/wav'}));
  const items=Array.from({length:12},(_,i)=>({id:(i+1).toString().padStart(20,'0'),label:'微型机械轻扣',name:i===11?'<script>alert(1)</'+'script>':'Clash · '+(i+1)+'.wav',duration:3,group:'动作',uses:['人名条轻落','按钮确认'],roles:['Whoosh','Hit'],sync:{Hit:.8,Whoosh:.45},onset:.06,peak_s:.57,segments:[{start:.3,text:'我太难了'}],reviewed:true,rate:48000,channels:2,codec:'pcm',peaks:Array.from({length:96},(_,j)=>Math.abs(Math.sin(j/6+i)*Math.cos(j/22)))}));
  const combos=Array.from({length:7},(_,i)=>({id:'0'+(i+1),duration:3,name:'重击碰撞',use:'打斗落点',formula:'Whoosh + Hit',layers:[{slot:1,name:'one',role:'Whoosh',at:.5},{slot:2,name:'two',role:'Hit',at:.8}]}));
  const file=t=>({name:'clip.wav',url,token:t});
  window.requests=[];
  window.slate={onBeforeClose(){},maple:async(op,data)=>{
    window.requests.push([op,data]);
    if(op==='status')return {groups:[{name:'动作'}],roles:['Whoosh','Hit'],combos};
    if(op==='search'){
      if(data.q==='slow'){await new Promise(r=>setTimeout(r,500));return {items:[],total:0}}
      return {items,total:items.length}
    }
    if(op==='prepare')return {files:(data.ids||[data.mode]).map(file)};
    if(op==='render')return {files:['out','a','b'].map(file),duration:3};
    return {};
  }};
 });
 await p.addScriptTag({content:body.split('(async()=>{render();\n const C=window.claude;')[0]+"\n S.set={projs:[],chars:[]};S.ready=true;ungate();render();window.checkS=()=>[S.view,S.items.length,S.open,S.q];\n}"});
 await p.click('#mp-nav');await p.waitForSelector('#panel.mp .card');
 const shot=async name=>{if(process.argv.includes('--'+name))console.log('SHOT'+(await p.screenshot({type:'jpeg',quality:84})).toString('base64')+'END')};
 const req=()=>p.evaluate(()=>window.requests);
 const drag=async sel=>p.locator(sel).first().dispatchEvent('dragstart');
 await p.click('#grid .card');await p.waitForFunction(()=>document.querySelector('#mp-audio')?.currentTime>.02);
 await p.waitForTimeout(450);await shot('grid');
 await drag('#grid .card');assert.equal((await req()).at(-1)[0],'drag');
 await p.click('[data-mp=jump]');await p.click('[data-mp=close]');
 await p.click('#grid .card .add');await p.locator('#grid .card').nth(1).click({modifiers:['Control']});
 await p.click('[data-mp=mix]');await p.locator('#drawer input[type=number]').first().fill('0.17');
 await p.click('[data-mp=render]');await p.waitForSelector('[data-mpd=render]');
 await drag('[data-mpd=tracks]');assert.deepEqual((await req()).at(-1)[1].tokens,['a','b']);
 assert.equal((await req()).find(([k])=>k==='render')[1].layers[0].offset,.17);
 await p.click('[data-mp=clear]');await p.click('[data-layout=list]');await p.click('[data-tab=combos]');
 await p.click('#grid .card');await p.click('[data-mp=omit]');await p.waitForTimeout(500);await shot('combo');
 assert((await req()).some(([k,v])=>k==='prepare'&&v.mode==='omit'));
 await p.click('[data-mp=solo]');await drag('[data-mpd="solo-1"]');assert.deepEqual((await req()).at(-1)[1].tokens,['solo']);
 await drag('[data-mpd=stems]');assert.deepEqual((await req()).at(-1)[1].tokens,['stems']);
 await p.click('[data-mp=close]');await p.click('[data-tab=premium]');await p.selectOption('[data-filter=role]','Hit');
 await p.fill('#q','slow');await p.press('#q','Enter');
 await p.fill('#q','我太难了');await p.press('#q','Enter');
 await p.waitForTimeout(620);assert((await req()).some(([k,v])=>k==='search'&&v.premium&&v.role==='Hit'&&v.q==='我太难了'));
 assert.equal(await p.locator('#grid .card').count(),12);
 await p.locator('#grid .card').first().focus();await p.keyboard.press('ArrowDown');
 assert.equal(await p.evaluate(()=>document.activeElement.dataset.row),'1');
 await p.locator('#grid .card').first().click({modifiers:['Control']});
 await p.locator('#grid .card').nth(2).click({modifiers:['Shift']});
 await drag('#grid .card');assert.equal((await req()).at(-1)[1].tokens.length,3);await p.click('[data-mp=clear]');
 assert.equal(await p.locator('#grid script').count(),0);
 await p.setViewportSize({width:1280,height:720});await p.click('#grid .card');await p.waitForTimeout(430);await shot('small');
 await p.click('[data-mp=back]');assert.deepEqual(await p.evaluate(()=>checkS()),['home',0,null,'']);
 await p.click('#mp-nav');await p.click('[data-v=audio]');assert.equal(await p.locator('#panel.mp').count(),0);
 assert.equal(await p.locator('#mp-audio').count(),0);assert.deepEqual(errors,[]);
 console.log('PASS: actual Slate transforms, mock API, search/drag/preview/layers/render/leave')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
