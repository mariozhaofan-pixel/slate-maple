/* Slate director projects. The scan, never a portable manifest, grants file access. */
const directorChoices=new Map(),directorCache=new Map();
let directorProjects=new Map();
const directorMarkdown=p=>/\.(?:md|markdown)$/i.test(p);
const directorLocalDoc=it=>it?.kind==='doc'&&/\.(?:md|markdown|fountain|prompt|edl)$/i.test(it.name);
const directorControl=p=>baseOf(p).toLowerCase()===directorModel.layout.file.toLowerCase();
const directorBackfill=(src,p)=>src?.legacy&&src.markdown===true&&keyPath(dirOf(p))===keyPath(src.path)&&directorMarkdown(p);
function directorInfo(it){
  if(it.director&&directorModel.allowed(it.director.type,it.kind)&&directorModel.get(it.director.type).cat===it.cat)return it.director;
  const d=directorModel.classify(it);
  if(directorModel.get(d.type).cat!==it.cat){d.type=directorModel.fallback(it);d.via='基础分类'}
  return d;
}
function directorSetType(it,id){
  if(id&&!directorModel.allowed(id,it.kind))return false;
  const prev=directorInfo(it);
  const natural=prev.manual&&directorModel.allowed(prev.autoType,it.kind)?prev.autoType:prev.type;
  const d={...prev,manual:!!id,type:id||natural};
  if(id)d.autoType=natural;
  else delete d.autoType;
  it.director=d;it.cat=directorModel.get(d.type).cat;
  return true;
}
function directorKnownProject(it){
  const p=it.director?.project;
  return p&&p!=='other'&&projOf(p)?p:null;
}
function directorConform(it){
  const d=it.director;
  if(!d)return;
  if(d.manual||d.via!=='基础分类'){
    if(directorModel.allowed(d.type,it.kind))it.cat=directorModel.get(d.type).cat;
  }else d.type=directorModel.fallback(it);
  const project=directorKnownProject(it);
  if(project&&!d.projectManual)it.proj=project;
}
function directorEditProject(it,before){
  if(it.proj!==before.proj&&it.director)it.director={...it.director,projectManual:true};
}
function directorRoots(){
  return (Array.isArray(S.set.directorRoots)?S.set.directorRoots:[]).filter(r=>
    r&&typeof r.path==='string'&&absolute(r.path)&&typeof r.proj==='string'&&
    ['auto','fixed','blocked'].includes(r.mode)&&(!r.uid||typeof r.uid==='string'));
}
function directorRemove(p){
  S.set.directorRoots=directorRoots().map(r=>r.proj===p.id?{path:r.path,proj:'',mode:'blocked'}:r);
  for(const it of S.items)if(it.director?.project===p.id){
    delete it.director.project;it.director.projectManual=true;
  }
}
function directorMatch(name,aliases=[],create=false){
  const title=String(name||'').trim().replace(/[\u0000-\u001f]/g,'').slice(0,30);
  if(!title)return null;
  for(const n of [title,...aliases]){
    const p=castMatch(n,S.set.projs)||castMatch(n,S.set.projs.map(p=>({name:p.dir,id:p.id})));
    if(p)return p.id;
  }
  if(!create||validName(title,S.set.projs))return null;
  const p=addProj(title);
  const aka=aliases.filter(x=>x!==title&&!castMatch(x,S.set.projs)).slice(0,12).join('、');
  if(aka){p.aka=aka;saveSet()}
  return p.id;
}
const directorDocStamp=e=>[e.st.size,Math.trunc(e.st.mtimeMs),e.identity||''].join('.');
const directorSystemPath=rel=>/(?:^|\/)(?:site-packages|__pycache__|node_modules|\.venv|venv|\.git)(?:\/|$)/i.test(rel);
function directorExcluded(entry){
  if(!entry?.p||!entry.root)return false;
  const path=keyPath(entry.p),root=keyPath(entry.root);
  if(!path.startsWith(root+'/'))return false;
  if(directorSystemPath(path.slice(root.length+1))||path.includes('/制作台账/_缓存/'))return true;
  // Exclusions narrow a grant. They can never introduce an additional path.
  return Array.isArray(S.set.directorExcludedDirs)&&S.set.directorExcludedDirs.some(p=>
    typeof p==='string'&&keyPath(p)!==root&&within(p,root)&&within(path,p));
}
async function directorReadMarker(entry,control){
  const k=keyPath(entry.p),stamp=directorDocStamp(entry),cached=directorCache.get(k);
  if(cached?.stamp===stamp)return cached;
  if(entry.st.size<1||entry.st.size>(control?4194304:524288))return null;
  try{
    const text=await F.readFile(entry.p,'utf8');
    const data=control?directorModel.manifest(JSON.parse(text.replace(/^\uFEFF/,''))):null;
    if(control&&!data)return null;
    const row={stamp,data,title:control?'':directorModel.title(entry.p.split('/').pop(),text,'index')};
    directorCache.set(k,row);return row;
  }catch{return null}
}
async function directorDiscover(entries,roots,excluded){
  const saved=directorRoots(),bindings=new Map(saved.map(r=>[keyPath(r.path),r]));
  const discovered=new Map(),markers=new Set(),indexFiles=new Map();
  const eligible=p=>[...roots.values()].some(s=>s.kind==='folder'&&!s.legacy&&within(p,s.path));
  // Keep explicit bindings for offline folders. A saved binding is always
  // intersected with an active, recursive source before it can affect a scan.
  for(const [key,b] of bindings){
    if(eligible(b.path)&&b.mode!=='blocked'&&projOf(b.proj))discovered.set(key,{...b});
  }
  for(const entry of entries){
    const {p,root,st}=entry,src=roots.get(keyPath(root));
    if(!src||src.legacy||src.kind!=='folder'||!within(p,root)||excluded.has(keyPath(p)))continue;
    const control=directorControl(p);
    if(!control&&!/^(?:00[_ .-]*)?(?:总目录索引|总索引|项目总索引|總目錄索引|项目总览|项目索引)\.(?:md|markdown)$/i.test(baseOf(p)))continue;
    if(src.since&&Math.max(st.birthtimeMs||0,st.mtimeMs||0)<src.since)continue;
    markers.add(keyPath(p));
    const dir=dirOf(p),k=keyPath(dir);
    if(bindings.get(k)?.mode==='blocked'&&!directorChoices.has(k))continue;
    const marker=await directorReadMarker(entry,control);
    if(!marker)continue;
    let r=indexFiles.get(k);
    if(!r){r={path:dir};indexFiles.set(k,r)}
    if(control){r.manifest=marker.data;r.stamp=marker.stamp}
    else r.title=marker.title;
  }
  for(const k of directorCache.keys())if(!markers.has(k))directorCache.delete(k);
  for(const [key,choice] of directorChoices){
    if(roots.get(key)?.kind!=='folder'||roots.get(key).legacy)continue;
    if(!indexFiles.has(key))indexFiles.set(key,{path:choice.path});
  }
  const byUid=new Map(saved.filter(r=>r.uid&&projOf(r.proj)).map(r=>[r.uid,r.proj]));
  for(const [k,r] of indexFiles){
    const m=r.manifest,prior=bindings.get(k),choice=directorChoices.get(k);
    const fixed=choice?choice.proj:prior?.mode==='fixed'?prior.proj:null;
    const uid=m?.id||prior?.uid;
    const retained=prior&&(!m||!prior.uid||prior.uid===m.id)&&projOf(prior.proj)?prior.proj:null;
    const byIdentity=uid?byUid.get(uid):null;
    const name=m?.name||r.title||baseOf(r.path);
    const project=(fixed&&projOf(fixed)?fixed:null)||byIdentity||retained||
      directorMatch(name,m?.aliases||[],true);
    if(!project)continue;
    if(uid)byUid.set(uid,project);
    const b={path:r.path,proj:project,mode:fixed?'fixed':'auto',...(uid?{uid}:{})};
    bindings.set(k,b);
    discovered.set(k,{...b,manifest:m,stamp:r.stamp});
  }
  const next=[...bindings.values()];
  if(JSON.stringify(next)!==JSON.stringify(saved)){S.set.directorRoots=next;saveSet()}
  directorProjects=discovered;
}
function directorContext(entry){
  const {p,root}=entry;
  if(keyPath(p)===keyPath(root))return null;
  let dir=dirOf(p);
  while(dir&&within(dir,root)){
    const r=directorProjects.get(keyPath(dir));
    if(r)return r;
    if(keyPath(dir)===keyPath(root))break;
    const next=dirOf(dir);if(next===dir)break;dir=next;
  }
  return null;
}
function directorStamp(r){return ['d1',r?.proj||'',r?.stamp||''].join('|')}
function directorRoleNames(names,project){
  const roster=S.set.chars.filter(c=>!c.proj||c.proj===project);
  const out=[];
  for(const n of names){
    const known=matchChar(n,roster);
    if(known)out.push(known);
    else if(project&&project!=='other'&&!/^(?:男主角?|女主角?|男配角?|女配角?|主角|新角色|未命名|其他|未知)$/.test(n)&&!charErr(n)&&!castMatch(n,S.set.chars)){
      out.push(addChar(n,project).name);
    }
  }
  return [...new Set(out)];
}
async function directorApply(it,entry,dirty=false,fresh=false){
  const context=directorContext(entry),stamp=directorStamp(context),prior=it.director;
  if(!dirty&&prior?.scan===stamp&&directorModel.allowed(prior.type,it.kind))return false;
  const root=context?.path||entry.root;
  const rel=keyPath(root)===keyPath(entry.p)?it.name:entry.p.slice(root.length+1);
  const opts={relative:rel,manifest:context?.manifest};
  // A directory import can itself be a classification folder. A single-file
  // grant never provides permission to inspect the surrounding directory.
  if(!context&&keyPath(root)!==keyPath(entry.p)&&directorModel.alias(baseOf(root),it.kind)){
    opts.relative=baseOf(root)+'/'+rel;
  }
  let d=directorModel.classify(it,opts);
  if(!it.localOnly&&directorMarkdown(it.name)&&entry.st.size>0&&entry.st.size<=524288&&
      (d.type==='doc'||!context||d.type==='index')){
    try{
      opts.head=(await F.readFile(entry.p,'utf8')).slice(0,4096);
      d=directorModel.classify(it,opts);
    }catch{/* Plain filenames still work if the file is momentarily locked. */}
  }
  let project=context?.proj;
  // A manifest has a single, explicit owner. An old index can share its
  // folder with other scripts. Only a title on the file itself can split it.
  if(directorMarkdown(it.name)&&!context?.manifest&&context?.mode!=='fixed'){
    const title=directorModel.title(it.name,context?'':opts.head,d.type);
    if(title)project=directorMatch(title,[],true)||project;
  }
  d.scan=stamp;
  if(prior?.manual&&directorModel.allowed(prior.type,it.kind)){
    d={...d,autoType:d.type,type:prior.type,manual:true};
  }
  if(project)d.project=project;
  if(prior?.projectManual)d.projectManual=true;
  const before=[it.cat,it.proj,JSON.stringify(prior),it.chars.join('\n'),it.st].join('|');
  if(fresh)inferLinkedMetadata(it);
  const incoming=d.characters;
  delete d.characters;
  it.director=d;
  if(project&&!d.projectManual)it.proj=project;
  if(d.via!=='基础分类'||d.manual||it.kind==='doc'||it.kind==='audio')it.cat=directorModel.get(d.type).cat;
  else d.type=directorModel.fallback(it);
  if(incoming&&!it.lock){
    const chars=directorRoleNames(incoming,it.proj);
    if(chars.length){it.chars=chars;it.cok=true;delete it.sug}
  }
  if(directorLocalDoc(it)){
    if(!it.proj)it.proj='other';
    if(it.st==='new'||it.st==='thinking')it.st='rule';
    it.offlineBatch='folder-initial';delete it.reid;delete it.linkedProbe;
  }
  return before!==[it.cat,it.proj,JSON.stringify(it.director),it.chars.join('\n'),it.st].join('|');
}
function directorDialog(paths){
  const modal=$('#modal'),single=paths.length===1;
  const summary=single?displayPath(paths[0]):paths.length+' 个项目目录';
  modal.hidden=false;
  modal.innerHTML='<div class="mc" id="director-import"><h3>导入导演项目</h3>'+
    '<p style="overflow-wrap:anywhere">'+esc(summary)+'</p>'+
    (single?'<label class="fl">项目归属<select id="director-owner"><option value="">自动识别项目名称</option>'+
     S.set.projs.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('')+'</select></label>':'')+
    '<p>按导演项目清单、总索引或文件夹名建立项目。独立子项目分开索引，已有素材仅在本机整理，原文件保留在原位。</p>'+
    '<p>持续监控所选目录及子目录。Markdown 仅在本机读取。'+(S.set.ai?'后续新增媒体将按设置使用 OpenAI 识别。':'当前仅使用本地分类。')+'</p>'+
    '<div class="ma"><button class="btn" data-m="no">取消</button><button id="director-confirm" class="btn pri" data-m="ok">授权并导入</button></div></div>';
  return new Promise(resolve=>{
    function finish(value){
      document.removeEventListener('keydown',escape,true);closeModal();resolve(value);
    }
    function escape(e){if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish(null)}}
    modal.onclick=e=>{
      const b=e.target.closest('[data-m]');
      if(b||e.target===modal)finish(b?.dataset.m==='ok'?($('#director-owner')?.value||''):null);
    };
    $('#director-confirm').focus();
  });
}
async function directorImport(){
  if(!activeLibrary||S.demo)return;
  let paths=[];
  try{
    paths=await window.slate.sources.pick();
    if(!paths.length)return;
    const choice=await directorDialog(paths);
    if(choice===null)return;
    const choices=new Map(paths.map(p=>[keyPath(p),{path:p,proj:choice}]));
    await addLinks(paths,true,[],choices);
    const p=paths.length===1?directorProjects.get(keyPath(paths[0])):null;
    if(p&&projOf(p.proj))openFolder('p:'+p.proj);
  }catch(e){toast(e.message,'err')}finally{await cancelLinkGrant();linksChanged()}
}

function directorDocRow(it){
  const d=directorInfo(it),p=projOf(it.proj),type=directorModel.get(d.type),idx=S.tray.indexOf(it.id);
  const segment=[['episode','集'],['segment','段']].flatMap(([k,u])=>Number.isInteger(d[k])?
    ['第'+d[k]+(d[k+'End']>d[k]?'–'+d[k+'End']:'')+u]:[]).join(' ');
  const folder=it.sourcePath&&keyPath(dirOf(it.sourcePath))!==keyPath(it.sourceRoot)?baseOf(dirOf(it.sourcePath)):'';
  const sub=[p?.name||'其他',type?.label,segment,folder&&folder!==type?.label&&folder!==p?.name?folder:''].filter(Boolean).join(' · ');
  const state=it.missing?'原件失联':it.st==='err'?'打开异常':d.status||'';
  const date=new Date(it.sourceMtime||it.created||it.added);
  const day=Number.isFinite(date.getTime())?[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('.'):'';
  const color=p?.c||'#9aa7b5';
  const kind=({index:'folder',script:'doc',handoff:'redo',prompt:'spark',ledger:'doc'})[d.type]||'doc';
  return '<div class="card dir-doc-row'+(S.sel.has(it.id)?' sel':'')+'" style="--c:'+esc(color)+'" data-id="'+it.id+
    '" data-kind="doc" data-drag="card" draggable="'+(!DRAG.ok)+'" tabindex="0" title="'+esc(it.name+'\n'+sub+(it.sourcePath?'\n'+displayPath(it.sourcePath):''))+'">'+
    '<span class="dir-file-icon">'+icon(kind,21)+'</span><div class="dir-file-copy"><div>'+esc(it.name)+'</div><small>'+esc(sub)+'</small></div>'+
    (state?'<span class="dir-version'+(it.missing?' er':'')+'">'+esc(state)+'</span>':'')+
    '<time>'+esc(day)+'</time><span class="dgh" draggable="true" title="拖到剪辑软件或资源管理器">'+icon('grip',12)+'拖出</span>'+
    '<button class="add'+(idx>=0?' in':'')+'" data-add title="'+(idx>=0?'从上传托盘拿掉':'加入上传托盘')+'">'+
    (idx>=0?idx+1:icon('plus',16))+'</button></div>';
}
