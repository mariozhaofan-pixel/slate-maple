'use strict';

// Source adapter for the bundled, immutable Mac web UI. Run before ui.cjs.
module.exports = html => {
  const lines = [''].concat(html.split(/\r?\n/));
  const patch = (n, from, to) => {
    if (!lines[n]?.includes(from)) throw Error('Slate source changed at line ' + n + ': ' + from);
    lines[n] = lines[n].replace(from, () => to);
  };
  const block = (a, b, start, code = '') => {
    if (!lines[a]?.includes(start)) throw Error('Slate source changed at line ' + a);
    lines.fill('', a, b+1);
    lines[a] = typeof code === 'function' ? code.toString() : code;
  };
  const body = fn => fn.toString().slice(fn.toString().indexOf('{') + 1, -1);

  block(448, 652, 'drag-helper');
  block(686, 686, 'const J=', body(function paths() {
    const slash = p => String(p).replace(/\\/g, '/');
    const J = (...args) => {
      const p = slash(args.filter(x => x !== '').join('/'));
      return (p.startsWith('//') ? '/' : '') + p.replace(/\/+/g,'/');
    };
    const keyPath = p => J(p).replace(/\/+$/, '').toLowerCase();
    const within = (p, root) => keyPath(p) === keyPath(root) || keyPath(p).startsWith(keyPath(root)+'/');
    const overlap = (a, b) => within(a, b) || within(b, a);
    const absolute = p => typeof p === 'string' && /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/)/i.test(slash(p))
      && !slash(p).split('/').some(n => n==='.' || n==='..');
    const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
    const validPart = n => !!n && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(n) && !reserved.test(n);
    const validRel = rel => typeof rel==='string' && slash(rel).split('/').every(n=>validPart(n) && !n.startsWith('.'));
  }));
  block(798,798,'const safe=',function safe(s) {
    const n=String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').trim().replace(/^[.]+|[. ]+$/g,'')||'未命名';
    return reserved.test(n) ? '_'+n : n;
  });
  patch(800,'if(dirOf(cur)===dir)','if(keyPath(dirOf(cur))===keyPath(dir))');

  // Never silently replace an unreadable pointer, settings file or index.
  block(752,752,'async function readJSON',async function readJSON(p,def) {
    let data;
    try { data=await F.readFile(p,'utf8'); }
    catch(e) { if(e.code==='ENOENT'||(!e.code&&/^(?:Error: )?ENOENT\b/.test(e.message)))return def;throw e; }
    try {
      const value=JSON.parse(data.replace(/^\uFEFF/,''));
      if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
      return value;
    } catch { throw Error('文件格式异常，已停止写入。请检查 '+p); }
  });
  block(756,758,'let saveT',body(function persistence(){
    let saveT=null, dirtyIndex=false, activeLibrary=false, lastPermissions='';
    const ptrPath=()=>J(S.home,'.daoyantai.json');
    const permissions=()=>({root:S.root,watch:S.set.watch||'',ai:S.set.ai===true});
    function persistIndex(){
      clearTimeout(saveT);
      if(!activeLibrary||S.demo||!dirtyIndex)return;
      dirtyIndex=false;
      return writeJSON(J(meta(),'index.json'),{v:1,items:S.items}).catch(e=>{
        dirtyIndex=true;toast('无法保存素材索引：'+e.message,'err');throw e;
      });
    }
    function save(){
      if(!activeLibrary||S.demo)return;
      dirtyIndex=true;clearTimeout(saveT);
      saveT=setTimeout(()=>persistIndex()?.catch(()=>{}),500);
    }
    function saveSet(){
      if(!activeLibrary||S.demo)return;
      const failed=e=>toast('无法保存设置：'+e.message,'err');
      writeJSON(J(meta(),'settings.json'),S.set).catch(failed);
      const state=permissions(),value=JSON.stringify(state);
      if(value!==lastPermissions){
        lastPermissions=value;
        writeJSON(ptrPath(),state).catch(e=>{lastPermissions='';failed(e)});
      }
    }
    async function flushLibrary(){
      if(!activeLibrary||S.demo)return;
      await persistIndex();
      await Promise.all(WQ.values());
    }
    window.slate?.onBeforeClose(flushLibrary);
  }));

  // File URLs use the host's range-capable media protocol. Thumbnails and AI inputs stay bounded.
  block(769,771,'async function fileURL',async function fileURL(it){
    return S.demo?demoArt(it):window.slate.mediaURL(pathOf(it));
  });
  patch(811,"['webm','mkv','srt']","['srt']");
  patch(822,'if(it.size>300e6)throw 0;','');
  patch(849,'&&it.size<250e6','');
  patch(1218,'&&it.size<450e6','');
  patch(1218,'pv.replaceChildren(v);', "v.onerror=()=>{if(S.open===id)set('<button class=\"btn sm\" data-d=\"open\">当前编码无法预览，使用系统播放器打开</button>')};pv.replaceChildren(v);");
  patch(1220,'pv.append(a);', "a.onerror=()=>{if(S.open===id)set('<button class=\"btn sm\" data-d=\"open\">使用系统播放器打开</button>')};pv.append(a);");
  patch(1644,'||it.size>160e6','');
  patch(1221,'!S.demo&&TEXT_EXT','!S.demo&&it.size<=8e6&&TEXT_EXT');

  block(778,778,'async function moveFile',async function moveFile(a,b) {
    try { await F.rename(a,b); }
    catch(e) {
      if(!/EXDEV/.test(e.message)&&e.code!=='EXDEV')throw e;
      const before=await F.stat(a);
      await F.copyFile(a,b);
      const [after,copy]=await Promise.all([F.stat(a),F.stat(b)]);
      if(copy.size!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs)
        throw Error('复制时源文件发生变化，已保留原件。');
      try {await S.desk.shell.trashItem(a)}
      catch {
        if(S.set.watch&&within(a,S.set.watch)){S.set.watch='';saveSet();}
        toast('复制完成，但原文件无法移至回收站，已保留原件：'+a,'warn');
      }
    }
  });
  patch(780,"p===S.root||p.startsWith(S.root+'/')","within(p,S.root)");
  patch(780,'st=await F.stat(p)','st=await F.lstat(p);if(st.isSymbolicLink)return');
  patch(782,"if(e.name.startsWith('.'))","if(e.isSymbolicLink||e.name.startsWith('.'))");
  patch(784,'S.items.unshift(it);','S.items.unshift(it);save();');
  patch(790,'，AI 正在分類','，正在整理');
  block(791,795,'async function importDropped',async function importDropped(files){
    if(!activeLibrary||S.demo)return;
    let count=0,handled=false;
    S.importing++;
    try {
      for(const file of files){
        if(extOf(file.name)==='json'&&file.size<3e5){
          let roster=null;
          try{roster=importRoster(JSON.parse(await file.text()))}catch{}
          if(roster){handled=true;rosterToast(roster);S.redrawSet?.();continue;}
        }
        if(!kindOf(file.name)||!validPart(file.name))continue;
        handled=true;
        try {
          const source=window.slate.pathForFile(file);
          if(source&&within(source,S.root)){toast('该文件已在素材库中','warn');continue;}
          const destination=await uniquePath(J(S.root,INBOX),file.name);
          if(source)await F.copyFile(source,destination);
          else if(file.size<=32e6)await F.writeFile(destination,new Uint8Array(await file.arrayBuffer()));
          else throw Error('无法获取原文件路径，请从资源管理器选择文件。');
          const it=newItem(destination,file.name,{birthtimeMs:file.lastModified,size:file.size});
          S.items.unshift(it);save();enqueue(it);count++;
          if(count%8===0)render();
        }catch(e){toast('无法导入「'+file.name+'」：'+e.message,'err');}
      }
    }finally{S.importing--;render();}
    if(count)toast('已复制 '+count+' 个文件，原件保留');
    else if(!handled)toast('请选择图片、视频、音频或文档。整组文件请用「整理文件夹」。','warn');
  });
  patch(1059,"if(e.name.startsWith('.'))","if(e.isSymbolicLink||e.name.startsWith('.'))");
  patch(1063,'map(i=>i.rel)','map(i=>keyPath(i.rel))');
  patch(1063,'map(f=>f.rel)','map(f=>keyPath(f.rel))');
  patch(1064,'known.has(f.rel)','known.has(keyPath(f.rel))');
  patch(1069,'!seen.has(i.rel)','!seen.has(keyPath(i.rel))');
  patch(1069,'if(!await F.exists(pathOf(it)))', "if(!await F.exists(meta()))return;if(!await F.exists(pathOf(it)))");
  patch(1074,'if(!e.isFile','if(S.set.watch!==w)break;if(e.isSymbolicLink||!e.isFile');
  patch(1077,'prev.size===st.size','st.size>0&&prev.size===st.size&&prev.mtimeMs===st.mtimeMs');
  patch(1077,'W.set(p,{size:st.size})','W.set(p,{size:st.size,mtimeMs:st.mtimeMs})');
  patch(1303,"d===S.root||d.startsWith(S.root+'/')||S.root.startsWith(d+'/')","overlap(d,S.root)");
  patch(1305,'S.set.watch=d;', "if(!await confirmBox('确认监看此文件夹？',d+' 内符合条件的素材将自动移入素材库，原位置不再保留。','开始监看',true)){reopen();return}W.clear();S.set.watch=d;");
  patch(1306,"S.set.watch='';","W.clear();S.set.watch='';");
  patch(1261,'await F.rm(J(dir,e.name))','await S.desk.shell.trashItem(J(dir,e.name))');
  patch(1367,'if(e.isDirectory&&','if(!e.isSymbolicLink&&e.isDirectory&&');
  patch(888,'S.aiOff=false;', "if(!S.set.ai){toast('请先在设置中启用 AI 识别','warn');return}S.aiOff=false;");
  patch(1048,'if(!S.sample||S.aiOff)','if(!S.set?.ai||!S.sample||S.aiOff)');
  patch(1674,'S.aiOff=false;', "if(!S.set.ai){toast('请先在设置中启用 AI 识别','warn');return}S.aiOff=false;");
  block(1401,1402,'async function exportRoster',async function exportRoster(){
    try{
      let i=1,p=J(S.home,'Downloads','Slate 名單.json');
      while(await F.exists(p))p=J(S.home,'Downloads','Slate 名單-'+(++i)+'.json');
      await F.writeFile(p,JSON.stringify(rosterJSON(),null,1),'utf8');
      await S.desk.shell.showItemInFolder(p).catch(()=>{});
      toast('已导出到下载文件夹：'+baseOf(p));
    }catch(e){toast('无法保存名单：'+e.message,'err');}
  });

  // Keep HTML5 for internal reordering and use an explicit handle for native file drag.
  patch(217,'pointer-events:none','pointer-events:auto;cursor:grab;z-index:3');
  patch(1116,'<span class="dgh">','<span class="dgh" draggable="true" title="拖到资源管理器或剪辑软件。也可按住 Alt 拖动卡片。">');
  patch(1116,'按住拖動','拖出');
  patch(1193,'data-drag="item"','data-drag="item" draggable="true"');
  patch(1239,'data-drag="tray"','data-drag="tray" draggable="true"');
  block(1464,1566,'drag out',body(function winDrag(){
    const DRAG={ds:false,ok:false};
    let mvPt=null;
    const nativeDrag=()=>DRAG.ds;
    function dragStart(){document.documentElement.classList.add('dragok');}
    function dragRefresh(){}
    function dragOff(){}
    document.addEventListener('dragstart',e=>{
      const el=e.target.closest?.('[data-drag]');
      if(!el||S.demo||!activeLibrary)return;
      const where=el.dataset.drag;
      if(where==='card'&&!e.altKey&&!e.target.closest('.dgh'))return;
      e.preventDefault();e.stopImmediatePropagation();
      if(DRAG.ds)return;
      let list=[];
      if(where==='tray')list=S.tray.map(byId);
      else if(where==='card'){
        const it=byId(el.dataset.id);
        if(it)list=S.sel.has(it.id)&&S.sel.size>1?visible().filter(x=>S.sel.has(x.id)):[it];
      }else list=[byId(S.open)];
      list=list.filter(Boolean);
      if(!list.length)return;
      const iconPath=list[0].thumb?J(meta(),'thumbs',list[0].id+'.png'):'';
      DRAG.ds=true;
      (async()=>{
        try{await window.slate.startDrag(list.map(pathOf),iconPath);}
        catch(e){toast('无法拖出，请使用 Ctrl+C 复制文件。'+e.message,'warn');}
        finally{DRAG.ds=false;dropOff();}
      })();
    },true);
  }));
  block(1571,1571,'setTimeout','}');
  block(1648,1653,'按住卡片','let md=null,nagT=0;');
  block(1655,1655,'!DRAG.p');
  block(1661,1661,'if(!done&&out'," if(!done&&out&&Date.now()-nagT>5000){nagT=Date.now();toast('向外复制请拖动卡片上的「拖出」，或按住 Alt 拖动卡片。')}});");

  patch(1289,'<button class="btn sm" data-s="rescan">','<button class="btn sm" data-s="winroot">切换素材库</button><button class="btn sm" data-s="rescan">');
  lines[1300]+="\n  if(k==='winroot'){await chooseLibrary(false);return}";
  block(1803,1813,'async function boot',body(function winBoot(){
    async function chooseLibrary(recovery){
      if(activeLibrary&&busy()){toast('请等当前任务完成后再切换素材库','warn');return;}
      try{
        const chosen=await window.slate.pickFolder('选择已有素材库或空文件夹','使用此文件夹',S.home);
        if(!chosen)return;
        const root=J(chosen).replace(/\/+$/,'');
        if(!absolute(root)||!validPart(baseOf(root)))throw Error('请选择本地磁盘中的独立文件夹。');
        if(activeLibrary&&overlap(root,S.root))throw Error('请选择与当前素材库互不包含的文件夹。');
        const entries=await F.readdir(root);
        const md=entries.find(e=>e.name.toLowerCase()==='.director');
        if(md&&(!md.isDirectory||md.isSymbolicLink))throw Error('素材库元数据目录无效。');
        if(!md&&entries.some(e=>!['desktop.ini','thumbs.db','.ds_store'].includes(e.name.toLowerCase())))
          throw Error('请选择空文件夹或带 .director 目录的素材库。导入普通文件夹请使用「整理文件夹」。');
        if(!window.confirm('切换到以下素材库并重新加载？\n'+root+'\n现有文件不会搬移。新位置的监看和 AI 需重新启用。'))return;
        if(activeLibrary&&busy())throw Error('当前有任务正在运行，请稍后再试。');
        await flushLibrary();
        if(recovery&&await F.exists(ptrPath()))await F.copyFile(ptrPath(),ptrPath()+'.bak-'+Date.now());
        await writeJSON(ptrPath(),{root,watch:'',ai:false});
        activeLibrary=false;
        location.reload();
      }catch(e){toast(e.message,'err');}
    }
    function validateIndex(idx){
      if(!Array.isArray(idx.items))throw Error('素材索引格式不正确。');
      const ids=new Set();
      for(const it of idx.items){
        if(!it||typeof it.id!=='string'||!/^[\w-]{1,100}$/.test(it.id)||ids.has(it.id)||
           !validRel(it.rel)||!validPart(it.name)||typeof it.name!=='string'||!kindOf(it.name)||
           keyPath(baseOf(slash(it.rel)))!==keyPath(it.name)||!Object.hasOwn(CAT,it.cat)||
           !Array.isArray(it.chars)||!Array.isArray(it.tags))throw Error('素材索引含有无效记录或 Windows 不支持的路径，未覆盖索引。');
        ids.add(it.id);it.rel=slash(it.rel);
      }
      return idx.items;
    }
    async function boot(){
      try{
        S.home=await S.desk.os.homedir();
        const ptr=await readJSON(ptrPath(),null);
        const root=ptr?ptr.root:await window.slate.defaultLibrary();
        if(!absolute(root))throw Error('旧版或无效的素材库路径。请手动选择 Windows 上的素材库。');
        S.root=J(root).replace(/\/+$/,'');
        if(!absolute(S.root)||!validPart(baseOf(S.root)))throw Error('不能将磁盘根目录用作素材库。');
        if(ptr&&!(await F.exists(S.root)))throw Error('找不到素材库，请连接原磁盘后重试。\n'+S.root);
        if(await F.exists(S.root)){
          const dirs=await F.readdir(S.root);
          const md=dirs.find(e=>e.name.toLowerCase()==='.director');
          if(md&&(!md.isDirectory||md.isSymbolicLink))throw Error('无效的元数据目录。');
          if(!md&&dirs.some(e=>!['desktop.ini','thumbs.db','.ds_store'].includes(e.name.toLowerCase())))
            throw Error('该位置已有其他文件。为避免误整理，请选择空文件夹或已有素材库。');
        }
        const settings=await readJSON(J(meta(),'settings.json'),{});
        S.items=validateIndex(await readJSON(J(meta(),'index.json'),{items:[]}));
        S.set={v:1,ai:false,precise:false,watch:'',watchSince:0,chars:null,projs:null,fixes:[],trayFmt:'at',...settings};
        S.set.ai=ptr?.ai===true&&settings.ai===true;
        if(!absolute(S.set.watch)||!ptr?.watch||keyPath(ptr.watch)!==keyPath(S.set.watch)||overlap(S.set.watch,S.root))
          S.set.watch='';
        else S.set.watch=J(S.set.watch);
        await F.mkdir(J(meta(),'thumbs'),{recursive:true});
        await F.mkdir(J(S.root,INBOX),{recursive:true});
        if(!ptr)await writeJSON(ptrPath(),permissions());
        lastPermissions=JSON.stringify(permissions());
        cleanSet();setSort(S.set.sort,true);
        S.ready=true;render();
        activeLibrary=true;
        if(!settings.refSeed||!Array.isArray(settings.projs)||!Array.isArray(settings.chars))saveSet();
        for(const it of S.items)if(it.st==='new'||it.st==='thinking'){it.st='new';enqueue(it);}
        rescan(false);setInterval(()=>rescan(false),180000);setInterval(poll,8000);poll();dragStart();
      }catch(e){
        activeLibrary=false;S.ready=false;
        gate('<div><h3>无法打开素材库</h3><p>'+esc(e.message||String(e))+'</p><br><button class="btn" id="retryLibrary">重试</button> <button class="btn pri" id="chooseLibrary">选择其他素材库</button></div>',true);
        $('#retryLibrary').onclick=()=>location.reload();
        $('#chooseLibrary').onclick=()=>chooseLibrary(true);
      }
    }
  }));
  return lines.slice(1).join('\n');
};
