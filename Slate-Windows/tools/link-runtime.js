/* Slate linked sources v1 */
let sourceList=[],linksPending=Promise.resolve(),polling=false;
const busy=()=>Q.running>0||Q.list.length>0||S.importing>0||polling;
const linkStable=new Map();
const linksChanged=()=>window.dispatchEvent(new Event('slate-sources'));
function linkTask(job){
  S.importing++;
  const task=linksPending.then(job).catch(e=>toast('来源同步失败：'+e.message,'err')).finally(()=>S.importing--);
  linksPending=task;
  return task;
}
function linkPrompt(paths){
  const m=$('#modal');m.hidden=false;
  const summary=paths.length===1?displayPath(paths[0]):paths.length+' 个文件夹';
  m.innerHTML='<div class="mc" id="link-choice"><h3>授权并监控文件夹</h3><p style="overflow-wrap:anywhere">'+esc(summary)+'</p>'+
    '<p>递归读取子文件夹，原文件不移动、不复制。已有素材仅在本机初分。'+
    (S.set.ai?'以后新增的素材会使用 OpenAI 识别，按量计费。':'以后新增的素材也只在本机整理。')+
    '</p><div class="ma" style="flex-wrap:wrap"><button class="btn" id="link-cancel" data-m="no">取消</button>'+
    '<button class="btn" id="link-new" data-m="new">仅今后新增</button>'+
    '<button class="btn pri" id="link-all" data-m="ok">包含已有素材</button></div></div>';
  return new Promise(resolve=>{
    function finish(value){
      document.removeEventListener('keydown',escape,true);
      closeModal();resolve(value);
    }
    function escape(e){if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish(null)}}
    document.addEventListener('keydown',escape,true);
    m.onclick=e=>{
      const b=e.target.closest('[data-m]');
      if(!b&&e.target!==m)return;
      finish(b?.dataset.m==='ok'?true:b?.dataset.m==='new'?false:null);
    };
    $('#link-cancel').focus();
  });
}
function excludesLinked(){
  return new Set((Array.isArray(S.set.linkExcluded)?S.set.linkExcluded:[]).filter(x=>typeof x==='string'));
}
async function forgetLinked(list){
  const skipped=excludesLinked();
  for(const it of list)if(it.sourcePath){
    skipped.add(keyPath(it.sourcePath));
    linkStable.delete(keyPath(it.sourcePath));
  }
  S.set.linkExcluded=[...skipped];
}
function detachLinkedItems(list){
  const ids=new Set(list.map(it=>it.id));
  for(const it of list){
    it.linkRemoved=true;dropThumb(it.id);FU.delete(it.id);PROBE.delete(it.id);S.sel.delete(it.id);
  }
  S.items=S.items.filter(it=>!ids.has(it.id));
  Q.list=Q.list.filter(id=>!ids.has(id));
  S.tray=S.tray.filter(id=>!ids.has(id));
  if(S.aiHits)S.aiHits=S.aiHits.filter(id=>!ids.has(id));
  if(ids.has(S.open))renderDrawer(null);
  for(const c of S.set.chars)c.refs=(c.refs||[]).filter(id=>!ids.has(id));
  save();saveSet();render();
}
function linkPermission(path,sources=sourceList){
  return sources.find(s=>s.kind==='file'?keyPath(path)===keyPath(s.path):
    within(path,s.path)&&(!s.legacy || keyPath(dirOf(path))===keyPath(s.path)&&kindOf(path)!=='doc'));
}
async function removeSource(p){
  if(!activeLibrary||S.demo)return;
  try{
    if(!await confirmBox('取消此来源的授权？',displayPath(p)+' 将停止监控。仅由此来源提供的条目和对应标签会从素材库移除，磁盘上的文件不变。','取消授权',true,'返回'))return;
    await linkTask(async()=>{
      sourceList=await window.slate.sources.remove(p);
      const remove=S.items.filter(it=>it.sourcePath&&within(it.sourcePath,p)&&!linkPermission(it.sourcePath));
      S.set.linkExcluded=[...excludesLinked()].filter(k=>!within(k,p)||linkPermission(k));
      detachLinkedItems(remove);
      await flushLibrary();
      toast('已取消授权，原文件未改动');
    });
  }finally{linksChanged()}
}
async function addLinks(paths,include,files){
  await linkTask(async()=>{
    const explicit=new Set(files.map(keyPath));
    const folders=paths.filter(p=>!explicit.has(keyPath(p)));
    sourceList=await window.slate.sources.add(paths,include);
    const skipped=excludesLinked();
    for(const p of explicit)skipped.delete(p);
    S.set.linkExcluded=[...skipped];saveSet();
    await syncLinks(true,{explicit,initial:include?folders:[]});
    await flushLibrary();
  });
}
async function importFolder(){
  if(!activeLibrary||S.demo)return;
  try{
    const paths=await window.slate.sources.pick();
    if(!paths.length)return;
    const include=await linkPrompt(paths);
    if(include!==null)await addLinks(paths,include,[]);
  }catch(e){toast(e.message,'err')}finally{await cancelLinkGrant();linksChanged()}
}
async function cancelLinkGrant(){
  try{await window.slate.sources.cancel()}catch(e){toast('清理临时授权失败：'+e.message,'err')}
}
async function importDropped(files){
  if(!activeLibrary||S.demo)return;
  try{
    const folders=[],single=[];
    let rosterCount=0;
    for(const file of files){
      if(extOf(file.name)==='json'&&file.size<3e5){
        let roster=null;
        try{roster=importRoster(JSON.parse(await file.text()))}catch{}
        if(roster){rosterCount++;rosterToast(roster);S.redrawSet?.();continue}
      }
      const p=window.slate.pathForFile(file);
      if(!p||within(p,S.root))continue;
      try{
        const st=await F.lstat(p);
        if(st.isDirectory)folders.push(p);
        else if(st.isFile&&kindOf(p)&&validPart(baseOf(p))&&!baseOf(p).startsWith('.'))single.push(p);
      }catch(e){toast('无法读取来源：'+e.message,'warn')}
    }
    if(!single.length&&!folders.length){if(!rosterCount)toast('请选择库外的本地素材或文件夹','warn');return}
    const include=folders.length?await linkPrompt(folders):true;
    if(include!==null)await addLinks([...single,...folders],include,single);
  }catch(e){toast('无法添加来源：'+e.message,'err')}finally{await cancelLinkGrant();linksChanged()}
}
function linkAssign(it,entry){
  const {p,root,identity,st}=entry;
  it.sourcePath=p;it.sourceRoot=root;it.orig=p;it.name=baseOf(p);
  it.rel=J('_linked',it.id,it.name);
  it.identity=identity||'';it.sourceMtime=Math.trunc(st.mtimeMs);it.size=st.size;
  it.sourceBirth=Math.trunc(st.birthtimeMs||0);
  delete it.missing;
}
function linkInitialCategory(it){
  if(it.kind==='image'){
    if(/角色|三视图|四视图|定妆|人设|肖像|人物|portrait/i.test(it.name))it.cat='char';
    else if(/场景|内景|外景|布景|景观|背景|环境|scene/i.test(it.name))it.cat='scene';
    else if(/道具|参考|色卡|海报|封面|服饰|logo/i.test(it.name))it.cat='ref';
  }
  ruleOnly(it);
}
function linkRefresh(it){
  dropThumb(it.id);FU.delete(it.id);PROBE.delete(it.id);
  it.kind=kindOf(it.name);it.thumb=false;it.w=it.h=it.dur=null;delete it.bad;
  if(it.err==='unreadable'){it.st='rule';delete it.err}
  it.linkedProbe='refresh';
  delete it.reid;
}
function linkStableNow(entry,quick){
  const key=keyPath(entry.p),stamp=entry.st.size+'|'+entry.st.mtimeMs;
  if(entry.st.size<=0){linkStable.delete(key);return false}
  if(quick){linkStable.delete(key);return true}
  const prev=linkStable.get(key),now=Date.now();
  if(!prev||prev.stamp!==stamp){linkStable.set(key,{stamp,at:now});return false}
  if(now-prev.at<1500||now-entry.st.mtimeMs<1500)return false;
  linkStable.delete(key);return true;
}
async function syncLinks(manual,{explicit=new Set(),initial=[],previous}={}){
  if(!activeLibrary||S.demo)return;
  polling=true;
  try{
    const sources=window.slate.sources;
    const before=JSON.stringify(sourceList);
    sourceList=await sources.list();
    if(JSON.stringify(sourceList)!==before)linksChanged();
    const {entries,offline=[],errors=0}=await sources.scan();
    if(!activeLibrary)return;
    const roots=new Map(sourceList.map(s=>[keyPath(s.path),s]));
    const linked=S.items.filter(it=>it.sourcePath);
    const paths=new Map(linked.map(it=>[keyPath(it.sourcePath),it]));
    const identities=new Map(),found=new Set(),seenPaths=new Set(),excluded=excludesLinked();
    for(const it of linked)if(it.identity)identities.set(it.identity,identities.has(it.identity)?null:it);
    const all=new Set(entries.map(e=>keyPath(e.p)));
    const newItems=[],jobs=[];
    let changed=0,missing=0;
    for(const entry of entries){
      const {p,root,st,identity}=entry;
      const key=keyPath(p),src=roots.get(keyPath(root));
      if(!src||!kindOf(p)||!validRel(baseOf(p))||seenPaths.has(key)||excluded.has(key))continue;
      seenPaths.add(key);
      let it=paths.get(key);
      if(!it&&identity){
        const prior=identities.get(identity);
        if(prior&&!found.has(prior)&&!all.has(keyPath(prior.sourcePath))&&
          (!prior.sourceBirth||!st.birthtimeMs||Math.abs(prior.sourceBirth-st.birthtimeMs)<2))it=prior;
      }
      if(it){
        found.add(it);
        const edited=it.size!==st.size||Math.abs(it.sourceMtime-st.mtimeMs)>1||!!(it.identity&&identity&&it.identity!==identity);
        if(edited&&!linkStableNow(entry,explicit.has(key)))continue;
        if(edited||it.missing||p!==it.sourcePath||root!==it.sourceRoot||identity!==it.identity||!Number.isFinite(it.sourceMtime)){
          const oldKind=kindOf(it.name);
          linkAssign(it,entry);changed++;
          if(edited||oldKind!==kindOf(p)){linkRefresh(it);jobs.push(it)}
          else if((it.st==='new'||it.linkedProbe)&&!previous)jobs.push(it);
        }
        continue;
      }
      const picked=explicit.has(key);
      const born=Math.max(st.birthtimeMs||0,st.mtimeMs||0);
      if(!picked&&src.kind==='folder'&&src.since&&born<src.since)continue;
      const first=initial.some(folder=>within(p,folder));
      if(!linkStableNow(entry,picked||first))continue;
      it=newItem(p,p,st);linkAssign(it,entry);
      if(!picked&&src.kind==='folder'&&(first||born<=(src.createdAt||src.since||0))){
        it.offlineBatch='folder-initial';
        it.linkedProbe='index';
        linkInitialCategory(it);
      }
      newItems.push(it);jobs.push(it);
    }
    for(const key of linkStable.keys())if(!all.has(key))linkStable.delete(key);
    for(const it of linked){
      if(found.has(it))continue;
      if(!it.missing){it.missing=true;changed++}
      missing++;
    }
    if(newItems.length)S.items=newItems.concat(S.items);
    if(previous)resumePendingItems(previous);
    if(changed||newItems.length){
      save();render();
      if(S.open&&byId(S.open))renderDrawer(byId(S.open));
    }
    for(const it of jobs)if(!it.missing&&!it.localOnly&&!previous?.has(it.id))enqueue(it);
    if(manual){
      const parts=['新增 '+newItems.length+' 项'];
      if(changed)parts.push('更新 '+changed+' 项');
      if(linkStable.size)parts.push(linkStable.size+' 项等待写入完成');
      if(offline.length)parts.push(offline.length+' 个来源离线');
      if(missing)parts.push(missing+' 个文件暂不可用');
      if(errors)parts.push(errors+' 项无法读取');
      toast(parts.join('，')+'。原文件位置不变。',errors?'warn':'');
    }else if(newItems.length)toast('已关联 '+newItems.length+' 个新素材');
  }finally{polling=false}
}
function rescan(manual=false,options={}){
  if(!activeLibrary||S.demo)return;
  return linkTask(()=>syncLinks(manual,options));
}
function poll(){
  if(!polling&&!S.importing&&sourceList.length)rescan(false);
}

