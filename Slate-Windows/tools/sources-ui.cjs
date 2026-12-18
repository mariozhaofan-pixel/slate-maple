'use strict';
// Run after offline-guard, link-sync and virtual-library.
const style = `
#source-panel{display:grid;grid-template-columns:minmax(0,1fr);gap:9px}
#source-panel h4{flex:1;margin:0}
#source-panel p{font-size:12.5px;line-height:1.6;color:var(--mute)}
.source-list{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;max-height:225px;overflow:auto;scrollbar-width:thin}
.source-line{display:flex;align-items:center;gap:12px;padding:10px 12px;background:rgba(0,0,0,.22);border:1px solid var(--line);border-radius:12px;font-size:13px}
.source-line>svg{color:var(--acc);flex:none}
.source-line>div{min-width:0;flex:1}
.source-path{display:block;user-select:text;overflow-wrap:anywhere;line-height:1.45}
.source-info{display:flex;flex-wrap:wrap;align-items:center;gap:5px 12px;font-size:12px;color:var(--mute);margin-top:4px}
.source-info [data-s=source-recycle]{height:25px;padding:0 8px;border-radius:8px;font-size:12px}
.source-info [data-s=source-recycle][aria-pressed=true]{color:#91debd;border-color:rgba(145,222,189,.4);background:rgba(145,222,189,.08)}
.source-recycle-note{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
.source-recycle-note p{flex:1 1 260px;min-width:0;margin:0}
.source-status{color:#91debd}
.source-status.off{color:#ffbe9c}
.source-status:before{content:'';display:inline-block;width:6px;height:6px;background:currentColor;border-radius:50%;margin-right:5px;vertical-align:2px}
#source-panel summary{cursor:pointer;color:var(--mute);font-size:13px;padding:3px}
#source-files[open] summary{margin-bottom:6px}
#source-panel [data-s=source-remove]:hover{color:#ff9f9f}
#drawer .info dd.path{white-space:normal;overflow-wrap:anywhere}
#drawer .badn span{flex:1}
#drawer .btn:disabled,#source-panel button:disabled{opacity:.58;cursor:default}
`;
// This function is injected into the library's existing lexical scope.
function sourceUI() {
  function sourceLine(source) {
    const folder = source.kind === 'folder';
    const online = source.online !== false;
    const path = esc(displayPath(source.path));
    const withMarkdown = source.legacy && source.markdown === true;
    const period = source.since ? (withMarkdown ? '媒体仅新增，MD 含已有文件' : '仅新增') : '全部文件';
    const range = withMarkdown ? '当前层媒体和 MD' : source.legacy ? '仅当前层媒体' : '含子文件夹';
    const scope = folder
      ? '<span>'+period+'</span><span>'+range+'</span>'
      : '';
    const enabled = source.autoRecycle === true;
    const toggle = folder && source.legacy === false
      ? '<button type="button" class="btn sm" data-s="source-recycle" data-path="'+esc(source.path)+
        '" aria-pressed="'+enabled+'" aria-label="自动回收 '+path+'">自动回收 · '+(enabled?'开':'关')+'</button>'
      : '';
    return '<div class="source-line">'+icon(folder?'folder':'doc',18)+
      '<div><span class="source-path" title="'+path+'">'+path+'</span><div class="source-info">'+
      '<span class="source-status'+(online?'':' off')+'">'+(online?'在线':'不可用')+'</span>'+scope+toggle+
      '</div></div><button type="button" class="btn sm" data-s="source-remove" data-path="'+esc(source.path)+
      '" aria-label="取消授权 '+path+'">取消授权</button></div>';
  }
  function sourceRows(){
    const folders=sourceList.filter(x=>x.kind==='folder'),files=sourceList.filter(x=>x.kind==='file');
    const watchHint=folders.some(x=>x.legacy && x.markdown===true)
      ? '旧监控只检查当前层。标有「当前层媒体和 MD」的文件夹也会收录 .md 和 .markdown 文件。重新添加同一文件夹可包含子文件夹和其他文档。'
      : '旧监控只检查当前层的图片、视频和音频。重新添加同一文件夹可包含子文件夹和文档。';
    return '<div class="row"><h4>授权来源 · '+folders.length+' 个文件夹</h4>'+
      '<button class="btn sm" data-s="rescan">'+icon('redo',15)+'刷新</button>'+
      '<button class="btn pri sm" data-s="source-add">'+icon('plus',15)+'添加文件夹</button></div>'+
      '<p>只在 Slate 中整理。分类、改名和移除记录都不会移动或删除原文件。</p>'+
      (folders.length?'<div class="source-list" id="source-folders">'+folders.map(sourceLine).join('')+'</div>':'<p>还未授权文件夹。添加后可持续监控新增素材。</p>')+
      (folders.some(x=>x.legacy)?'<p>'+watchHint+'</p>':'')+
      '<div class="source-recycle-note"><p>仅回收已登记的代理视频、多格视频拼图和工具缓存。保留单帧和编号帧。核对原件、72 小时未变化且未发现引用后送到 Windows 回收站，清空后才释放磁盘空间。</p>'+
      '<button type="button" class="btn sm" data-s="source-recycle-log">查看回收记录</button></div>'+
      (files.length?'<details id="source-files"><summary>单独授权的文件 · '+files.length+' 个</summary><div class="source-list">'+files.map(sourceLine).join('')+'</div></details>':'<p>单独授权的文件 · 0 个</p>');
  }
  function refreshSourceRows(){
    const el=document.querySelector('#modal #source-panel');
    if(!el)return;
    const positions=Array.from(el.querySelectorAll('.source-list'),node=>node.scrollTop);
    const expanded=el.querySelector('details')?.open;
    el.innerHTML=sourceRows();
    if(expanded && el.querySelector('details'))el.querySelector('details').open=true;
    el.querySelectorAll('.source-list').forEach((node,i)=>{node.scrollTop=positions[i]||0});
  }
  window.addEventListener('slate-sources',refreshSourceRows);
}
const sourceActions=`
  if(k==='source-add'||k==='source-remove'||k==='rescan'||k==='source-recycle'||k==='source-recycle-log'){
    const panel=m.querySelector('#source-panel');
    const expanded=panel.querySelector('details')?.open;
    const pos=m.querySelector('.sscroll').scrollTop;
    const buttons=panel.querySelectorAll('button');
    buttons.forEach(node=>node.disabled=true);
    try{
      if(k==='source-add')await importFolder();
      else if(k==='source-remove')await removeSource(b.dataset.path);
      else if(k==='source-recycle-log')await window.slate.sources.recycleLog();
      else if(k==='source-recycle'){
        const source=sourceList.find(x=>x.path===b.dataset.path&&x.kind==='folder'&&x.legacy===false);
        if(!source)return;
        const library=S.root;
        const updated=await window.slate.sources.recycle(source.path,source.autoRecycle!==true);
        if(S.root===library&&Array.isArray(updated))sourceList=updated;
      }
      else await rescan(true);
    } catch(error){toast(error.message||'更新授权来源失败','err')}
    finally{
      buttons.forEach(node=>node.disabled=false);
      if(m.hidden && S.redrawSet===draw && k!=='rescan')reopen();
      if(m.querySelector('#source-panel')&&S.redrawSet===draw){
        refreshSourceRows();
        if(expanded && m.querySelector('#source-files'))m.querySelector('#source-files').open=true;
        m.querySelector('.sscroll').scrollTop=pos;
      }
    }
    return;
  }
  `;
module.exports = html=>{
  if(html.includes('id="source-panel"'))return html;
  function patch(from,to){
    if(!html.includes(from))throw Error('Missing source UI anchor: '+from);
    html=html.replace(from,()=>to);
  }
  function block(start,end,to){
    const a=html.indexOf(start), b=html.indexOf(end,a+1);
    if(a<0||b<=a)throw Error('Missing source UI section: '+start);
    html=html.slice(0,a)+to+html.slice(b);
  }
  patch('</head>','<style>'+style+'</style>\n</head>');
  block('切换素材库</button><button class="btn sm" data-s="rescan">','</div></div>','切换素材库</button>');const code=sourceUI.toString();
  patch('function openSettings(){',code.slice(code.indexOf('{')+1,-1)+'\nfunction openSettings(){');
  block('<div class="sec"><h4>监控文件夹','<div class="sec"><h4>AI 识别','\n <div class="sec" id="source-panel">${sourceRows()}</div>\n ');
  block("if(k==='rescan'){","if(k==='addc'){",sourceActions);
  patch('const state=it.st===',`const state=it.missing?'<span class="tag er">原件失联</span>':it.st===`);
  block('  ${it.bad?`<div class="badn">','  ${it.sug?.length?',[
    '  ${it.missing?`<div class="badn">${icon("eyeoff",16)}<span>原件失联。请检查磁盘或文件路径。分类和标签已保留。</span><button class="btn sm" data-d="source-rescan">重新扫描</button></div>`:it.bad?`<div class="badn">${icon("eyeoff",16)}<span>文件可能尚未下载完成或已损坏。文件可用后，请刷新来源。</span></div>`:""}',
    ''
  ].join('\n'));
  patch('d.classList.add(\'open\');loadPreview(it)',`d.classList.add('open');
    if(it.missing){
      d.querySelectorAll('[data-d="open"],[data-d="finder"],[data-d="copy"],[data-d="ai"],[data-d="anchor"]').forEach(b=>b.disabled=true);
      d.querySelector('.ddrag')?.remove();
      d.querySelector('#pv').innerHTML='<div class="big">'+icon('eyeoff',40)+'<span>找不到原文件</span></div>';
      return;
    }
    loadPreview(it)`);
  patch("if(b.dataset.d==='close'){",`if(b.dataset.d==='source-rescan'){(async()=>{
    b.disabled=true;
    try{await rescan(true);if(S.open===it.id)renderDrawer(byId(it.id))}
    catch(error){toast(error.message||'扫描失败','err')}
    finally{b.disabled=false}})()
    return;
  }
  if(b.dataset.d==='close'){`);
  html=html.replaceAll('每个分类、每个项目一个文件夹','仅在 Slate 中整理，原文件保留在原位')
    .replaceAll('整理一个文件夹','添加文件夹')
    .replaceAll('照搬进素材库的时间','按加入索引的时间')
    .replaceAll('把文件夹中的素材移入库中，原文件会被移走','监控授权目录，原文件保留在原位')
    .replaceAll('将文件夹中的素材移入库中，原文件会被移走','监控授权目录，原文件保留在原位')
    .replaceAll('通过右上角「导入」选择文件可保留原件。整理或监控文件夹会移动原件。','从「导入」添加文件夹或选择文件，Slate 只建立索引。')
    .replaceAll('拖入或选择文件会保留原件，整理或监控文件夹会移动原件。','添加文件夹或拖入文件，只建立索引，不移动原件。')
    .replaceAll('放开，收进素材库','松开以添加到素材库')
    .replaceAll('拖进来的文件会复制一份；要整个搬，用「导入 › 整理文件夹」','只建立索引，原文件保留在原位')
    .replaceAll('复制一份进来，原文件不动；也可以直接拖进窗口','原地索引选中的文件，也可直接拖入')
    .replaceAll('监控文件夹</b><span>自动将新素材移入库中，原文件会被移走','管理授权来源</b><span>查看监控范围、状态或取消授权')
    .replaceAll('扫描在资源管理器中添加的素材','重新扫描授权来源，检查失联的文件')
    .replaceAll('导入普通文件夹请使用「整理文件夹」','添加普通文件夹请使用「导入 › 添加文件夹」')
    .replaceAll('新位置的监控和 AI 需重新启用。','每个库独立管理授权来源，请确认 AI 设置。')
    .replaceAll('素材库位置</h4>','素材库位置（索引和缓存）</h4>')
    .replaceAll('删除项目不会删文件，素材会移到「其他」','删除项目后素材归入「其他」，原文件不变')
    .replaceAll('在 资源管理器 中显示','在资源管理器中显示')
    .replaceAll('<dt>位置</dt>${pathLabel(pathOf(it),true)}${it.orig&&','<dt>文件位置</dt>${pathLabel(pathOf(it),true)}${!it.sourcePath&&it.orig&&keyPath(it.orig)!==keyPath(pathOf(it))&&')
    .replaceAll('<dt>原位置</dt>','<dt>历史来源</dt>');
  return html;
};




