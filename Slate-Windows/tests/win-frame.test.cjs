'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const frame=require('../tools/win-frame.cjs');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8').replaceAll('\r\n','\n');
let original=read('original/Slate-原始碼/index.html');
for(const stage of ['workflow','ui','offline-guard','link-sync','link-rules','virtual-library','sources-ui','cast-search','cast-context']){
  original=require('../tools/'+stage+'.cjs')(original);
}
const html=frame(original);
const code=html.match(/<script>([\s\S]*?)<\/script>/)[1];
test('native caption buttons and one app brand with safe overlay area',()=>{
  assert.match(read('app/main.cjs'),/titleBarStyle:'hidden',titleBarOverlay:\{color:'#00000000',symbolColor:'#F4F7FA',height:32\}/);
  assert.equal(frame(html),html);
  for(const id of ['logo','mini','win-caption','win-titlebar'])assert.equal(html.split('id="'+id+'"').length,2);
  assert.ok(html.includes(original.match(/<div class="brand">[^\n]*id="mini"[^>]*><\/button><\/div>/)[0]));
  assert.match(html,/env\(titlebar-area-width,/);
  assert.match(html,/env\(titlebar-area-height,/);
  assert.match(html,/body #modal\{top:var\(--win-title-height\)/);
  assert.match(html,/id="win-titlebar" aria-hidden="true"><div id="win-caption"><\/div><\/div>/);
  assert.doesNotMatch(html.match(/<style id="win-frame">[\s\S]*?<\/style>/)[0],/#shell|#nav|\.fd|#panel|\.card|#grid|#drawer/);
  new vm.Script(code);
});
test('shipping UI retains the original folder, media and sidebar styles',()=>{
  const built = read('app/index.html');
  const originalStyles = s=>[...s.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/g)].map(m=>m[0]);
  for(const style of originalStyles(original))assert.ok(built.includes(style),'missing original styles');
  assert.doesNotMatch(built,/id="win-(skin|filter|drawer|navigation)"/);
  assert.match(built,/class="brand"/);
  assert.match(built,/id="win-caption"/);
});
test('sidebar toggles with accessible label, state and icon tracking',()=>{
  let mini=false;
  const button={setAttribute(name,value){this[name]=value;}};
  const shell={classList:{toggle(name){assert.equal(name,'mini');return mini=!mini;}}};
  const toggle=code.match(/\$\('#mini'\)\.onclick=[\s\S]*?\n  };/)[0];
  vm.runInNewContext(toggle,{$:s=>s==='#mini'?button:shell});
  button.onclick();assert.equal(button['aria-expanded'],'false');assert.equal(button.title,'展开侧栏');
  button.onclick();assert.equal(button['aria-expanded'],'true');assert.equal(button['aria-label'],'收起侧栏');
});
