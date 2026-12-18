'use strict';
// Grants are local to this Windows account and catalog. No path in a portable
// index or settings file can grant read access to a file on this machine.
const fs=require('node:fs'), io=fs.promises;
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const slash=p=>p.replaceAll('\\','/');
function key(p) {
  if(typeof p!=='string'||!/^[a-z]:[\\/]/i.test(p)||/[\r\n\0]/.test(p)) fail('EINVAL','无效的本地路径');
  return slash(path.resolve(p)).toLowerCase();
}
function fail(code,detail){throw Object.assign(Error(code+': '+detail),{code});}
const media=/\.(?:png|jpe?g|webp|heic|heif|gif|bmp|tiff?|avif|mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|aiff?)$/i;
const markdown=/\.(?:md|markdown)$/i;
const document=/\.(?:txt|pdf|docx?|pages|json|srt|ass|vtt|rtf|csv|tsv|xlsx|fountain|prompt|edl)$/i;
const ignored=/^(?:\.|~|\$|desktop\.ini$|thumbs\.db$|(?:node_modules|__MACOSX|__pycache__|cache|caches|tmp|temp|venv|system volume information|windows|program files(?: \(x86\))?|programdata|appdata|recycler|recovery|found\.\d+)$)|\.(?:crdownload|partial|filepart|download|tmp|part|temp|bak|swp)(?:\.[^.]+)?$/i;
const time=n=>Number.isSafeInteger(n)&&n>=0?n:0;
const canRecycle=r=>r.kind==='folder'&&r.legacy===false;
const supported=(name,legacy=false,includeMarkdown=false)=>media.test(name)||
  ((!legacy||includeMarkdown===true)&&markdown.test(name))||(!legacy&&document.test(name));
const allowed=(name,legacy,includeMarkdown)=>!ignored.test(name)&&supported(name,legacy,includeMarkdown);
const mapLimited=async (items,fn)=>{
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(12,items.length)},async()=>{
    while(cursor<items.length)await fn(items[cursor++]);
  }));
};

// A single line-oriented, shell-free helper per scan checks attributes that
// Node does not surface (hidden/system, junctions, and cloud placeholders).
function visibility(helper){
  let proc,waiting=null,broken=false;
  function stop(){
    broken=true;
    if(waiting){clearTimeout(waiting.timer);waiting.reject(Object.assign(Error('无法读取文件属性'),{code:'EIO'}));waiting=null;}
    proc?.kill();
  }
  function open(){
    proc=spawn(helper,['--visible'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    proc.on('error',stop);proc.on('exit',stop);proc.stdin.on('error',stop);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data',chunk=>{
      if(!waiting)return;
      const w=waiting;
      w.data+=chunk;
      if(w.data.length>w.n*4+1){stop();return;}
      if(!w.data.endsWith('\n'))return;
      const a=w.data.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
      if(a.length<w.n)return;
      if(a.length!==w.n || a.some(x=>x!=='0'&&x!=='1')){stop();return;}
      waiting=null;clearTimeout(w.timer);w.resolve(a.map(x=>x==='1'));
    });
  }
  async function filter(paths){
    if(!helper||!paths.length)return paths;
    if(broken)fail('EIO','无法读取文件属性');
    if(!proc)open();
    const found=[];
    for(let at=0;at<paths.length;at+=1024){
      const batch=paths.slice(at,at+1024);
      const flags=await new Promise((resolve,reject)=>{
        waiting={n:batch.length,data:'',resolve,reject,timer:setTimeout(stop,15000)};
        proc.stdin.write(batch.map(p=>path.normalize(p)).join('\n')+'\n','utf8');
      });
      found.push(...batch.filter((_,i)=>flags[i]));
    }
    return found;
  }
  return {filter,end:()=>proc?.stdin.end()};
}
function createSources({dir,files,home,dialog,getWindow,legacyWatch,visibleHelper}){
  const original=key(files.library()), pending=new Map();
  let active='',manifest,records=[],queue=Promise.resolve(),epoch=0;
  const fileFor=lib=>path.join(dir,'sources-'+createHash('sha256').update(lib).digest('hex')+'.json');
  const valid=lib=>{if(lib!==key(files.library()))fail('ECANCELED','素材库已切换');};
  function serialize(job){
    const lib=key(files.library());
    const handle=queue.then(async()=>{valid(lib);await restore(lib);valid(lib);return job(lib);});
    queue=handle.catch(()=>{});
    return handle;
  }
  async function commit(lib,next,{grantsChanged=true}={}){
    const tmp=manifest+'.'+randomUUID()+'.tmp';
    await io.mkdir(dir,{recursive:true});
    try{
      await io.writeFile(tmp,JSON.stringify({v:1,library:lib,sources:next}),{flag:'wx',mode:0o600});
      valid(lib);
      if(grantsChanged)files.setSources(next);
      try{await io.rename(tmp,manifest);}
      catch(e){if(grantsChanged&&key(files.library())===lib)files.setSources(records);throw e;}
      records=next;
      if(grantsChanged)epoch++;
      valid(lib);
    }finally{await io.unlink(tmp).catch(()=>{});}
  }
  async function restore(lib){
    if(active===lib)return;
    active='';pending.clear();records=[];epoch++;files.setSources([]);
    manifest=fileFor(lib);
    let d;
    try{d=JSON.parse(await io.readFile(manifest,'utf8'));}
    catch(e){
      if(e.code!=='ENOENT')fail('EIO','本机授权清单无法读取，未覆盖原文件。请检查 '+manifest);
      if(lib===original&&legacyWatch?.path){
        try{
          const p=files.validateSource(legacyWatch.path,true);
          const st=fs.lstatSync(p,{throwIfNoEntry:false});
          if(!st||st.isDirectory())records.push({path:p,kind:'folder',since:time(legacyWatch.since),createdAt:Date.now(),legacy:true});
        }catch{/* Do not authorize an unsafe or redirected legacy path. */}
      }
      await commit(lib,records);active=lib;return;
    }
    valid(lib);
    if(d?.v!==1||d.library!==lib||!Array.isArray(d.sources))fail('EIO','本机授权清单格式错误，请检查 '+manifest);
    for(const r of d.sources){
      if(!r||typeof r.path!=='string'||!['file','folder'].includes(r.kind)||
          !Number.isSafeInteger(r.since)||r.since<0||!Number.isSafeInteger(r.createdAt)||r.createdAt<0||
          typeof r.legacy!=='boolean')fail('EIO','本机授权记录无效，请检查 '+manifest);
      key(r.path);
      const record={path:r.path,kind:r.kind,legacy:r.legacy,since:time(r.since),createdAt:time(r.createdAt)};
      // Only the local manifest can opt a migrated watch into flat Markdown access.
      if(r.kind==='folder'&&r.legacy&&r.markdown===true)record.markdown=true;
      if(canRecycle(record)&&r.autoRecycle===true)record.autoRecycle=true;
      records.push(record);
    }
    // If an authorized path has since become a junction, keep it visible for
    // removal but don't let it prevent access to unrelated folders.
    refreshGrants();
    active=lib;
  }
  function refreshGrants(){
    const safe=records.filter(r=>{
      try{
        const p=files.validateSource(r.path,true);
        const st=fs.lstatSync(p,{throwIfNoEntry:false});
        return !st||(r.kind==='folder'?st.isDirectory():st.isFile());
      }catch{return false;}
    });
    files.setSources(safe);
    return safe;
  }
  function status(){
    return records.map(r=>{
      let online=false;
      try{
        const p=files.check(r.path);
        const st=fs.lstatSync(p,{throwIfNoEntry:false});
        online=!!st&&(r.kind==='folder'?st.isDirectory():st.isFile());
      }catch{}
      return {...r,online};
    });
  }
  function remember(paths){
    if(active!==key(files.library()))return [];
    const accepted=[];
    for(const p of paths){
      try{
        const normalized=files.validateSource(p);
        const st=fs.lstatSync(normalized,{bigint:true});
        const kind=st.isDirectory()?'folder':'file';
        if(kind==='file'&&!allowed(path.basename(normalized),false))continue;
        files.grant(normalized);
        pending.set(key(normalized),{path:normalized,kind,dev:st.dev,ino:st.ino});
        accepted.push(normalized);
      }catch{/* Invalid drops never grant additional access. */}
    }
    return accepted;
  }
  async function pick(){
    const lib=await serialize(x=>x);
    const r=await dialog.showOpenDialog(getWindow(),{title:'选择授权的素材文件夹',buttonLabel:'选择文件夹',
      defaultPath:home,properties:['openDirectory','multiSelections','dontAddToRecent']});
    if(r.canceled)return [];
    valid(lib);
    const selected=remember(r.filePaths);
    if(!selected.length&&r.filePaths.length)fail('EACCES','请选择独立的本地文件夹，不能与素材库重叠');
    return selected;
  }
  function add(paths,includeExisting=true){
    return serialize(async lib=>{
      if(!Array.isArray(paths)||typeof includeExisting!=='boolean')fail('EINVAL','缺少原生授权');
      const next=new Map(records.map(x=>[key(x.path),x])),now=Date.now();
      for(const raw of paths){
        const k=key(raw),r=pending.get(k);
        if(!r)fail('EACCES','请通过系统选择器或拖放授权');
        const p=files.validateSource(r.path);
        const st=fs.lstatSync(p,{bigint:true});
        if(st.dev!==r.dev||st.ino!==r.ino||st.isDirectory()!==(r.kind==='folder'))fail('EACCES','文件位置已变化，请重新授权');
        next.set(k,{path:p,kind:r.kind,since:includeExisting?0:now,createdAt:now,legacy:false});
      }
      if(paths.length)await commit(lib,[...next.values()]);
      for(const p of paths)pending.delete(key(p));
      return status();
    });
  }
  function remove(p){
    return serialize(async lib=>{
      const k=key(p),next=records.filter(r=>key(r.path)!==k);
      if(next.length!==records.length)await commit(lib,next);
      pending.clear();return status();
    });
  }
  function setRecycle(p,enabled){
    return serialize(async lib=>{
      if(typeof enabled!=='boolean')fail('EINVAL','自动回收开关必须是布尔值');
      const k=key(p),index=records.findIndex(r=>key(r.path)===k);
      if(index<0||!canRecycle(records[index]))fail('EACCES','只能为已授权的递归文件夹设置自动回收');
      const record={...records[index]};
      if(enabled){
        const root=files.validateSource(record.path,true);
        const st=fs.lstatSync(root,{throwIfNoEntry:false});
        if(st&&!st.isDirectory())fail('EACCES','授权位置已不是文件夹');
        record.autoRecycle=true;
      }else delete record.autoRecycle;
      const next=records.slice();
      next[index]=record;
      // A preference edit must not cancel pending picks or block disabling
      // a source that has gone offline or become a junction since approval.
      await commit(lib,next,{grantsChanged:false});
      return status();
    });
  }
  async function scan(){
    const {lib,version,roots}=await serialize(lib=>({lib,version:epoch,roots:status()}));
    const ensure=()=>{valid(lib);if(epoch!==version)fail('ECANCELED','授权范围已改变，请刷新');};
    const visible=visibility(visibleHelper);
    const offline=[],seen=new Set(),entries=[];
    let errors=0;
    // The widest authorized interval wins. On ties prefer the most specific
    // source, but never discard a separate parent/child authorization.
    roots.sort((a,b)=>a.since-b.since||b.path.length-a.path.length);
    try{
      const online=new Set(await visible.filter(roots.filter(x=>x.online).map(x=>x.path)));
      // A flat watch with Markdown enabled covers its existing Markdown too.
      // A recursive parent scanned first may still have a cutoff for those files.
      const flatMarkdown=new Map(roots.filter(r=>r.markdown===true&&online.has(r.path)).map(r=>[key(r.path),r.path]));
      for(const source of roots){
        ensure();
        const root=source.path;
        if(!online.has(root)){offline.push(root);continue;}
        async function addEntry(p){
          if(seen.has(key(p)))return;
          try{
            const st=await io.lstat(p,{bigint:true});
            if(!st.isFile()||st.isSymbolicLink())return;
            seen.add(key(p));
            const mdRoot=source.kind==='folder'&&source.since&&markdown.test(p)&&flatMarkdown.get(key(path.dirname(p)));
            entries.push({p,root:mdRoot||root,identity:st.ino?String(st.dev)+':'+String(st.ino):'',
              st:{size:Number(st.size),mtimeMs:Number(st.mtimeMs),birthtimeMs:Number(st.birthtimeMs)}});
          }catch{errors++;}
        }
        if(source.kind==='file'){if(allowed(path.basename(root),false))await addEntry(root);continue;}
        const dirs=[root];
        while(dirs.length){
          ensure();
          const current=dirs.pop();
          let contents;
          try{
            files.check(current);
            contents=await io.readdir(current,{withFileTypes:true});
          }catch{
            if(current===root)offline.push(root);
            errors++;continue;
          }
          if(current!==root&&contents.some(e=>e.name.toLowerCase()==='.director'&&e.isDirectory()))continue;
          const children=new Set(),paths=[];
          for(const e of contents){
            if(e.isSymbolicLink()||ignored.test(e.name))continue;
            const p=current+'/'+e.name;
            if(e.isDirectory()&&!source.legacy)children.add(p);
            else if(!e.isFile()||!allowed(e.name,source.legacy,source.markdown))continue;
            paths.push(p);
          }
          const found=await visible.filter(paths);
          await mapLimited(found,async p=>{if(children.has(p))dirs.push(p);else await addEntry(p);});
        }
      }
      ensure();
      return {entries,offline,errors};
    }finally{visible.end();}
  }
  // A damaged list must not prevent the user from opening their existing
  // catalog. The first list/scan call retries and displays the precise error.
  async function init(){
    try{return await serialize(status);}
    catch{
      active='';records=[];pending.clear();files.setSources([]);
      return [];
    }
  }
  function cancel(){
    return serialize(()=>{pending.clear();refreshGrants();return status();});
  }
  return {init,list:()=>serialize(status),pick,acceptDrop:remember,add,remove,setRecycle,scan,cancel};
}
module.exports={createSources,allowed,supported};
