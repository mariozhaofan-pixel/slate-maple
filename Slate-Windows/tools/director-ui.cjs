'use strict';
const fs=require('node:fs'),path=require('node:path');

module.exports=function directorUI(html){
  if(html.includes('const directorView=(()=>'))return html;
  const replace=(from,to)=>{
    if(html.split(from).length!==2)throw Error('Director UI anchor changed: '+from.slice(0,110));
    html=html.replace(from,()=>to);
  };
  const section=(from,until,to)=>{
    const start=html.indexOf(from),end=html.indexOf(until,start);
    if(start<0||end<start)throw Error('Director UI section changed: '+from);
    replace(html.slice(start,end),to);
  };
  const runtime=fs.readFileSync(path.join(__dirname,'director-view.js'),'utf8');
  const anchor='/* ---------- static chrome ---------- */';
  replace(anchor,runtime+'\n'+anchor);
  replace("id:'ref',name:'参考'","id:'ref',name:'道具与参考'");
  replace("sub:'提示词、剧本、交接文件'","sub:'总索引、剧本、接续、提示词与台账'");
  replace('placeholder="搜索素材"','placeholder="搜索文件、素材或角色"');
  replace('<div id="projs"></div>','<div id="director-strip"><div id="projs"></div><div id="director-bar" hidden></div></div>');

  section('function visible(){let a;','function setAccent(){',
    'function visible(){return directorView.snapshot().items}\nfunction counts(){return directorView.snapshot().counts}\n');
  replace('function render(){if(mapleView.active)return;setAccent();',
    'function render(){if(mapleView.active)return;directorView.renderFrame(()=>{setAccent();');
  replace('renderBulk();renderTray();dragRefresh();qState()}','renderBulk();renderTray();dragRefresh();qState()})}');
  replace('save();paintCard(it);renderNav();renderTop();if(S.open===it.id)renderDrawer(it);prog();pump()',
    'save();directorView.refreshItem(it);if(S.open===it.id)renderDrawer(it);prog();pump()');
  section(" if($('#projs .chipin'))return;","function renderRail(){",' directorView.draw()}\n');
  replace("$('#tt').textContent=v.name;","$('#tt').textContent=directorView.title(v.name);");
  replace("'AI 找到 '+S.aiHits.length+' 个'","'AI 找到 '+visible().length+' 个'");
  replace("const items=S.items.filter(i=>i.cat==='char'&&inProj(i));","const items=directorView.snapshot().roles;");
  replace("S.view=b.dataset.v;if(S.view==='home')","S.view=b.dataset.v;directorView.navigate();if(S.view==='home')");
  replace("$('#projs').onclick=e=>{const a=","$('#projs').onclick=e=>{if(e.target.closest('[data-projects]')){directorView.expand();return}const a=");
  replace('S.proj=b.dataset.p;S.char=null;S.limit=300;render();enterGrid()','directorView.project(b.dataset.p);render();enterGrid()');
  replace("else{S.view='recent';S.proj=id}","else{S.view='recent';S.proj=id}directorView.reset();");
  section(" const lab=(S.view==='recent'",' const state=it.missing?', '');
  replace('<span class="dot"><i></i>${esc(lab)}</span>','${directorView.badge(it)}');

  // Keep the parent's category drag targets and project/role controls. One shared
  // change routine updates both the old category and the new hand-picked subtype.
  section('<select data-b="cat">','<select data-b="proj">','${directorView.bulk()}');
  section("  if(kind==='cat'){if(val!=='inbox'", "  if(kind==='proj')",
    "  if((kind==='cat'||kind==='director')&&!directorView.change(it,kind,val)){skip++;continue}\n");
  replace('save();render();toast(`已更新 ${r.n} 个','save();render();if(S.open)renderDrawer(byId(S.open));toast(`已更新 ${r.n} 个');
  replace('个类型不符合跳过（例如视频不能放进人物）','个文件类型不匹配，已跳过');
  replace('  <label class="fl">描述<textarea id="f-desc"', '  ${directorView.details(it)}\n  <label class="fl">描述<textarea id="f-desc"');
  const picker=html.match(/<div class="fl"><span>项目<span class="hint">[^\n]*data-d="addproj"[^\n]*<\/div><\/div>/);
  if(!picker)throw Error('Director UI project picker changed');
  replace(picker[0],'${directorView.projectPicker(it,`'+picker[0]+'`)}');
  replace('  <div class="fl">分类<div class="chips">${[\'inbox\',...allowedCats(it.kind)]',
    '  <div class="fl">大类<div class="chips">${[\'inbox\',...allowedCats(it.kind)]');
  replace("if(b.dataset.cat)editItem(it,x=>{x.cat=b.dataset.cat;if(x.cat!=='inbox'&&!x.proj)x.proj='other'});",
    "if(b.dataset.cat)editItem(it,x=>directorView.change(x,'cat',b.dataset.cat));");
  replace("if(t.id==='f-desc'){it.desc=",
    "if(t.id==='f-director'){editItem(it,x=>directorView.change(x,'director',t.value));return}\n if(t.id==='f-desc'){it.desc=");
  replace('fn(it);it.lock=true;const hard=',
    "if(fn(it)===false){toast('文件类型与分类不匹配','warn');renderDrawer(it);return}it.lock=true;const hard=");
  replace('save();paintCard(it);renderNav();renderTop();renderRail();if(S.open===it.id)renderDrawer(it)',
    'save();render();if(S.open===it.id)renderDrawer(it)');
  replace("const pre=document.createElement('pre');pre.textContent=t.slice(0,6000);pv.replaceChildren(pre)",
    'directorView.preview(it,pv,t)');

  replace('</head>',String.raw`<style>
#director-strip,#director-bar{display:contents}
#director-bar[hidden],#panel.mp #director-bar,#panel.home #director-bar{display:none}
#panel:not(.mp):not(.home) #director-strip:has(#director-bar:not([hidden])){
  display:flex;flex:none;align-items:center;flex-wrap:wrap;gap:8px 14px;padding:0 26px 13px;min-width:0
}
#panel:not(.mp) #director-strip #projs{
  padding:0;max-height:clamp(68px,16vh,175px);overflow:auto;scrollbar-width:thin;min-width:0;align-items:center
}
#director-strip .dir-pname{max-width:min(25vw,230px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#director-main,#director-types,.dir-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
#director-main{margin-left:auto}
#director-main .seg button{height:26px;padding-inline:13px}
#director-main .seg button.on{background:color-mix(in srgb,var(--acc) 16%,transparent);color:var(--ink)}
#director-bar select{height:31px;padding:0 6px;max-width:145px;border-radius:10px;border:1px solid var(--line);font-size:12.5px;color:var(--mute);background:var(--glass)}
#director-bar select.on{color:var(--ink);border-color:color-mix(in srgb,var(--acc) 44%,transparent)}
#director-bar select option,#f-director option{background:#171d20;color:var(--ink)}
#director-bar .dir-clear{display:grid;place-items:center;width:28px;height:28px;border:0;border-radius:50%;color:var(--mute);background:var(--glass)}
#director-types{flex-basis:100%;gap:3px 8px}
#director-types button{display:inline-flex;align-items:center;gap:6px;border:0;border-radius:9px;height:30px;background:transparent;color:var(--mute);padding:0 10px;white-space:nowrap;font-size:13px;font-weight:600}
#director-types button span{font-size:11px;opacity:.7;font-variant-numeric:tabular-nums}
#director-types button[aria-pressed=true]{background:color-mix(in srgb,var(--acc) 15%,transparent);color:var(--ink)}
#director-types button:hover,#director-main button:hover{background:rgba(255,255,255,.10);color:var(--ink)}
#director-types select{height:28px;background:transparent;border-color:transparent}
#director-types select:has(option:checked:not([value=""])){background:var(--glass);color:var(--ink)}
#director-strip :focus-visible,#drawer #f-director:focus-visible{outline:2px solid var(--acc);outline-offset:-2px}
#grid .card .dot{max-width:calc(100% - 68px)}
#grid .card .dot i{flex:none}
#grid .card .dot>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#panel:not(.mp) #bulk select{max-width:150px}
#panel:not(.mp) #drawer .db>.fl{flex-shrink:0}
#drawer .dir-project-picker{flex:none;font-size:13px;overflow-wrap:anywhere}
#drawer .dir-project-picker summary{cursor:pointer;color:var(--ink);line-height:1.7}
#drawer .dir-project-picker[open] summary{margin-bottom:10px}
#drawer #pv.dir-text{display:flex;flex-direction:column;align-items:stretch;min-height:170px}
#drawer .dir-text pre{font:14px/1.8 system-ui,sans-serif;overflow-wrap:anywhere;color:var(--ink);scrollbar-width:thin;flex:1}
.dir-actions{flex:none;justify-content:flex-end}
#drawer .dir-actions{border-top:1px solid var(--line);padding:7px 9px}
#modal #director-reader{width:min(920px,100%);height:86vh;background:#171e21}
#director-reader h3{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#director-reader textarea{flex:1;resize:none;min-height:0;width:100%;font:16px/1.95 system-ui,sans-serif;color:var(--ink);border-radius:12px;border:1px solid var(--line);background:#101619;padding:22px clamp(16px,4vw,52px);user-select:text;outline:0;scrollbar-width:thin}
#director-reader textarea:focus{border-color:color-mix(in srgb,var(--acc) 36%,transparent)}
@media(max-width:1100px){
  #director-main{margin-left:0}
  #director-types{gap:3px}
  #director-types button{padding-inline:8px}
}
</style></head>`);
  return html;
};
