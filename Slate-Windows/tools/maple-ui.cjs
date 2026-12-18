'use strict';
const fs=require('node:fs'),path=require('node:path');
module.exports=function mapleUI(html){
  const replace=(from,to)=>{
    if(html.split(from).length!==2)throw Error('MAPLE anchor changed: '+from);
    html=html.replace(from,()=>to);
  };
  const runtime=fs.readFileSync(path.join(__dirname,'maple-runtime.js'),'utf8');
  const anchor='/* ---------- static chrome ---------- */';
  replace(anchor,runtime+'\n'+anchor);
  for(const name of ['render','renderTop','renderRail','renderGrid','renderBulk','renderTray','renderDrawer','qState']){
    const m=html.match(new RegExp('function '+name+'\\([^)]*\\)\\{'));
    if(!m)throw Error('Missing Slate renderer '+name);
    replace(m[0],m[0]+'if(mapleView.active)return;');
  }
  replace('function renderNav(){','function renderNav(){if(mapleView.active)return;');
  replace('if(isHome())paintHome()}','if(isHome())paintHome();mapleView.nav()}');
  replace('<div class="seg" id="sort">','<div class="seg" id="mp-layout"><button data-layout="grid">网格</button><button data-layout="list">列表</button></div><div class="seg" id="sort">');
  replace('</head>',String.raw`<style>
#mp-layout,#panel.mp #sort,#panel.mp #impb,#panel.mp #tray,#panel.mp #rail,#panel.mp #dnote{display:none}
#panel.mp #mp-layout{display:flex}
#panel.mp{--c:var(--acc);--ins:min(370px,35%);min-width:0}
#panel.mp #drawer{--c:var(--acc);width:var(--ins)}
#panel.mp:has(#drawer.open){padding-right:var(--ins)}
#panel.mp #top{gap:9px;padding-block:16px 10px}
#panel.mp .tools{flex:1;justify-content:end;min-width:235px}
#panel.mp .search{flex:1;min-width:155px;max-width:520px;width:auto}
#panel.mp #ts button{app-region:no-drag;-webkit-app-region:no-drag}
#panel.mp .ttl h1{font-size:22px}
#panel.mp .pj{padding-inline:10px}
.mp select{height:30px;padding-inline:7px;background:var(--glass);border:1px solid var(--line);border-radius:10px;font:inherit;font-size:12.5px;color:var(--ink);max-width:135px}
.mp select option{background:#171c1f}
.mp .card{--c:var(--acc);aspect-ratio:auto;height:146px;display:flex;flex-direction:column;gap:7px;padding:12px;justify-content:space-between;min-width:0}
.mp .card:focus-visible,.mp .card.mp-selected{outline:1px solid var(--acc)}
.mp .card.sel{outline:2px solid var(--acc)}
.mp .card .mp-name{font-size:14px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-right:28px}
.mp .card .add{opacity:.82;top:6px;right:7px;width:26px;height:26px}
.mp .card .mp-preview,.mp .mp-row{display:flex;gap:7px;align-items:center;min-width:0}
.mp .mp-preview{color:var(--acc)}
.mp .mp-preview button{flex:none;border-radius:50%;width:29px;height:29px;display:grid;place-items:center;background:var(--glass);color:var(--acc);border:1px solid var(--line)}
.mp .mp-preview button:hover{color:#101719;background:var(--acc)}
.mp .mp-wave{flex:1;display:block;width:100%;min-width:0;height:40px}
.mp .mp-text{font-size:12.5px;line-height:1.5;color:var(--mute);overflow-wrap:anywhere}
.mp .card .mp-text{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.mp .card .k{margin:0;align-items:center}
.mp .card .tag.t{font-variant-numeric:tabular-nums}
.mp .mp-ok{color:var(--acc)}
#panel.mp #grid.mp-list{grid-template-columns:1fr;gap:6px}
.mp .mp-list .card{height:70px;display:grid;grid-template-columns:minmax(0,1fr) minmax(120px,25%) auto;grid-template-rows:1fr 1fr;column-gap:14px;row-gap:3px;padding:10px 45px 10px 12px;border-radius:12px}
.mp .mp-list .mp-preview{grid-column:2;grid-row:1/3}
.mp .mp-list .card .mp-name{padding:0}
.mp .mp-list .card .k{grid-row:1/3;grid-column:3}
.mp .mp-list .card .add{top:calc(50% - 13px)}
.mp .mp-list .card .k .tag:first-child{display:none}
.mp .mp-page{display:flex;align-items:center;justify-content:center;gap:12px;padding:16px;color:var(--mute);font-size:13px}
.mp .mp-drag{cursor:grab}
.mp .mp-drag:active{cursor:grabbing}
.mp .db{gap:12px}
.mp .db>*{flex-shrink:0}
.mp .db .chip{max-width:100%;height:auto;min-height:30px;white-space:normal;overflow-wrap:anywhere;padding-block:4px}
.mp .db .btn{font-size:12.5px;padding-inline:9px;height:34px}
.mp .db .acts{grid-template-columns:repeat(2,minmax(0,1fr))}
.mp .mp-player{display:block;width:100%;height:37px}
.mp .mp-track{padding:10px 0;border-top:1px solid var(--line)}
.mp .mp-track .chips{margin-top:7px}
.mp .mp-track .fn{font-size:13.5px}
.mp .mp-row{justify-content:space-between}
.mp .mp-row input{min-width:40px;width:100%;flex:1;accent-color:var(--acc)}
.mp .mp-row input[type=number]{width:78px;flex:none;padding:4px;border:1px solid var(--line);background:var(--glass);color:var(--ink);border-radius:7px}
.mp .mp-row small{white-space:nowrap;font-size:12px;color:var(--mute)}
.mp .mp-row .fn{flex:1}
.mp .mp-error{color:#ffc2c8;font-size:13px;overflow-wrap:anywhere}
.mp .mp-soft{color:var(--mute);font-size:12px;line-height:1.55}
.mp .mp-prompt{color:var(--acc);font-size:13px}
.mp .db .mp-wave{flex:none;color:var(--acc);height:54px;cursor:crosshair}
.mp .mp-pill{font-size:12px;color:var(--mute);padding:3px 7px}
@media(max-width:1190px){
 #panel.mp{--ins:330px}
 .mp .mp-list .k .tag:not(.t){display:none}
 #panel.mp .tools{flex-wrap:nowrap}
 #panel.mp:has(#drawer.open) #mp-layout{display:none}
}
@media(max-width:1020px){
 #panel.mp:has(#drawer.open){padding-right:0}
 #panel.mp #drawer{width:min(380px,95%);background:var(--panel)}
}
</style></head>`);
  return html;
};
