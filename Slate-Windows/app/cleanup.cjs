'use strict';
// Only explicitly opted-in local source grants can recycle a derivative. Never
// accept candidate paths from the renderer, settings, or the library catalog.
const fs=require('node:fs'),io=fs.promises,path=require('node:path');
const {prepareBin,regular,sha256,same}=require('./windows-bin.cjs');
const {matchesSheet}=require('./media.cjs');
const key=p=>path.resolve(p).replaceAll('\\','/').toLowerCase();
const inside=(p,root)=>key(p).startsWith(key(root)+'/');
const duration=72*60*60*1000;
const base='制作台账/_缓存/',marker=base+'清单.json',markers=['00_导演项目.json','00_总目录索引.md'];
const protectedWords=/验收|创作|关键帧|接续|尾帧|首帧|定帧|交付|采用|成片|人物|道具|声线|音色|封面|海报|角色|对照|参考|保留|keep|hero/i;
const subdirs={proxy:'代理/',sheet:'视频拼图/',cache:'工具/'};
const formats={proxy:/\.(?:mp4|mov)$/i,sheet:/^(?:sheet|contact[ _-]?sheet|all|联系表|视频拼图|质检拼图|逐帧拼图)[_-]?[0-9]{0,8}\.(?:jpe?g|png|webp)$/i,cache:/\.(?:f32|wave\.json|peak|pcm|tmp\.wav)$/i};
const hashRE=/^[0-9a-f]{64}$/;
function relative(p){
  return typeof p==='string'&&p.length<1800&&p.split('/').every(part=>part&&!part.startsWith('.')&&
    !/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part)&&!/^(?:con|prn|aux|nul|lpt\d|com\d)(?:\.|$)/i.test(part));
}
function validate(row){
  if(!row||typeof row!=='object'||typeof row.kind!=='string'||!Object.hasOwn(subdirs,row.kind)||!relative(row.path)||!relative(row.source)||
     typeof row.sha256!=='string'||typeof row.sourceSha256!=='string'||!hashRE.test(row.sha256)||!hashRE.test(row.sourceSha256))return false;
  if(row.kind==='sheet'){
    if(!Array.isArray(row.grid)||row.grid.length!==2||!row.grid.every(n=>Number.isInteger(n)&&n>=2&&n<=100))return false;
  }else if(Object.hasOwn(row,'grid'))return false;
  const prefix=base+subdirs[row.kind],suffix=row.path.slice(prefix.length);
  return row.path.startsWith(prefix)&&!protectedWords.test(suffix)&&formats[row.kind].test(path.posix.basename(row.path))&&
    !row.source.toLowerCase().startsWith(base)&&
    (row.kind==='cache'?/\.(?:mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|aiff?)$/i:/\.(?:mp4|mov|m4v|webm|mkv|avi)$/i).test(row.source);
}
function parse(raw){
  const data=JSON.parse(raw.replace(/^\uFEFF/,''));
  if(data?.schema!=='slate.cache/1'||!Array.isArray(data.entries)||data.entries.length>10000)return [];
  const seen=new Set();
  for(const row of data.entries){
    // Old manifests can contain numbered single-frame entries. Keep them inert.
    if(row?.kind==='frame')continue;
    if(!validate(row)||seen.has(row.path.toLowerCase()))return [];
    seen.add(row.path.toLowerCase());
  }
  return data.entries.filter(row=>row.kind!=='frame');
}
const ageOk=(st,now)=>Number(st.birthtimeMs)>0&&now-Math.max(Number(st.mtimeMs),Number(st.birthtimeMs),Number(st.ctimeMs))>=duration;
const normalize=v=>String(v).normalize('NFKC').replaceAll('\\','/').toLowerCase();
const cannotRead=/\.(?:prproj|aep|aepx|drp|drt|dra|fcpcache|fcpbundle|fcpproject|veg|ppj|kdenlive|osp|als|aup3|sesx|rpp|logicx|comp|blend|sqlite|db)$/i;
const readable=/\.(?:md|markdown|fountain|prompt|edl|txt|json|jsonl|csv|tsv|srt|ass|vtt|otio|xml|fcpxml|html?|ya?ml|jsx?|py|ps1|cmd|lua|bat|toml|ffconcat)$/i;
const used=(text,row)=>{
  const file=path.posix.basename(row.path);
  return text.includes(normalize(file))||text.includes(normalize(encodeURIComponent(file)))||
    text.includes(normalize(row.path))||text.includes(normalize(encodeURI(row.path)))||text.includes(row.sha256);
};
async function scanReferences(project,rows,check){
  // Unreadable project metadata and opaque editor projects veto this batch.
  // The contents never leave this process and are never written to a log.
  const dirs=[project],blocked=new Set();let count=0,bytes=0;
  const docs=[];
  while(dirs.length){
    const dir=dirs.pop();
    for(const e of await io.readdir(check(dir),{withFileTypes:true})){
      if(++count>60000)return null;
      if(e.isSymbolicLink())return null;
      if(e.name.startsWith('.')||/^(?:__pycache__|node_modules|venv)$/i.test(e.name))continue;
      const p=path.join(dir,e.name);
      if(e.isDirectory()){
        if(key(p)===key(path.join(project,base)))continue;
        if(cannotRead.test(e.name))return null;
        dirs.push(p);continue;
      }
      if(!e.isFile())continue;
      if(cannotRead.test(e.name))return null;
      if(!readable.test(e.name))continue;
      const st=await io.lstat(check(p),{bigint:true});
      if(!st.isFile()||st.size>16777216n||(bytes+=Number(st.size))>96*1024*1024)return null;
      const buff=await io.readFile(check(p));
      const raw=buff[0]===255&&buff[1]===254?buff.toString('utf16le'):buff.toString('utf8');
      if(raw.includes('\0')||raw.includes('\uFFFD'))return null;
      const text=normalize(raw);
      for(const row of rows)if(!blocked.has(row.path)&&used(text,row))blocked.add(row.path);
      docs.push({p,st});
    }
  }
  return {blocked,docs};
}
async function priorReceipts(dir){
  const seen=new Set();
  const logdir=path.join(dir,'recycle');
  if(!fs.existsSync(logdir))return seen;
  for(const f of await io.readdir(logdir)){
    if(!/^回收记录-\d{4}-\d\d-\d\d\.jsonl$/.test(f))continue;
    const p=path.join(logdir,f),st=await io.lstat(p);
    if(!st.isFile()||st.isSymbolicLink()||st.size>64*1024*1024)throw Error('回收记录异常');
    for(const line of (await io.readFile(p,'utf8')).split(/\r?\n/)){
      if(!line)continue;
      const rec=JSON.parse(line);
      if(rec.status==='已回收'&&rec.path&&rec.sha256)seen.add(key(rec.path)+'|'+rec.sha256);
    }
  }
  return seen;
}
function createCleanup({dir,files,sources,shell,helper,ffmpeg,closing=()=>false,now=Date.now,openBin=prepareBin}){
  const due=new Map();
  let running=false;
  const check=p=>files.check(p);
  const grant=s=>s.kind==='folder'&&!s.legacy&&s.online&&s.autoRecycle===true;
  async function readCatalog(){
    const p=check(path.join(files.library(),'.director','index.json'));
    const active=new Set();
    if(!fs.existsSync(p))return active;
    const index=JSON.parse((await io.readFile(p,'utf8')).replace(/^\uFEFF/,''));
    if(!Array.isArray(index?.items))throw Error('素材库尚未就绪');
    for(const i of index.items)if(i.sourcePath)active.add(key(i.sourcePath));
    return active;
  }
  async function processMarker(e,scan,permissions,seen,active){
    const m=check(e.p),project=path.dirname(path.dirname(path.dirname(m)));
    const grantFor=permissions.find(s=>grant(s)&&key(s.path)===key(e.root));
    if(!grantFor||!(key(project)===key(e.root)||inside(project,e.root)))return 0;
    if(!markers.some(n=>scan.has(key(path.join(project,n)))))return 0;
    const markerStat=await regular(m);
    if(markerStat.size>4194304n||!ageOk(markerStat,now()))return 0;
    const data=parse(await io.readFile(m,'utf8'));
    const candidates=[],sourcesByName=new Map(),scannedAt=now();
    const blockedByChild=p=>{
      for(let d=path.dirname(p);inside(d,project);d=path.dirname(d))if(markers.some(n=>scan.has(key(path.join(d,n)))))return true;
      return false;
    };
    for(const row of data){
      if(candidates.length>=40)break;
      const asset=path.join(project,row.path),src=path.join(project,row.source);
      if(!scan.has(key(src))||!inside(asset,project)||!inside(src,project)||blockedByChild(src)||blockedByChild(asset)||
         active.has(key(asset))||seen.has(key(asset)+'|'+row.sha256))continue;
      if(permissions.some(s=>key(s.path)!==key(grantFor.path)&&(s.kind==='file'?key(s.path)===key(asset):inside(asset,s.path)&&!grant(s))))continue;
      try{
        const st=await regular(check(asset)),original=await regular(check(src));
        if(st.nlink!==1n||!ageOk(st,scannedAt)||!ageOk(original,scannedAt)||st.dev!==original.dev||
           st.ino===original.ino||st.size>1073741824n||original.size>8589934592n)continue;
        if(row.kind==='proxy'&&st.size>=original.size)continue;
        if(row.kind==='sheet'&&!(await matchesSheet(check(asset),row.grid,ffmpeg)))continue;
        candidates.push({...row,asset,src,st,original});
      }catch{/* An incomplete or offline derivative is not recyclable. */}
    }
    if(!candidates.length)return 0;
    const refs=await scanReferences(project,candidates,check);
    if(!refs)return 0;
    const drive=path.parse(project).root[0].toUpperCase(),lib=files.library();
    const bin=await openBin({dir,library:lib,helper,drive,check,trashItem:p=>shell.trashItem(p)});
    let count=0;
    for(const c of candidates){
      if(closing()||files.library()!==lib)break;
      if(refs.blocked.has(c.path))continue;
      if(!sourcesByName.has(c.src))sourcesByName.set(c.src,await sha256(check(c.src)));
      if(sourcesByName.get(c.src)!==c.sourceSha256||await sha256(check(c.asset))!==c.sha256)continue;
      const verify=async()=>{
        const live=await sources.list();
        if(closing()||files.library()!==lib||!live.some(s=>grant(s)&&key(s.path)===key(e.root)&&s.createdAt===grantFor.createdAt)||
           !same(await regular(check(m)),markerStat)||!same(await regular(check(c.src)),c.original)||
           live.some(s=>s.kind==='file'&&key(s.path)===key(c.asset)))throw Error('授权或文件已变化');
        for(const d of refs.docs)if(!same(await io.lstat(check(d.p),{bigint:true}),d.st))throw Error('项目引用已变化');
      };
      await verify();
      await bin.send(c.asset,c.st,{kind:c.kind,original:c.src,sha256:c.sha256,sourceSha256:c.sourceSha256,
        why:(c.kind==='sheet'?('已核对视频拼图 '+c.grid.join('×')+'，'):'')+'导演缓存清单、原件与衍生文件校验一致，72 小时未变，未检出引用'},verify);
      seen.add(key(c.asset)+'|'+c.sha256);count++;
    }
    return count;
  }
  async function scan(){
    const result=await sources.scan();
    if(running||closing()||result.errors||result.offline?.length)return result;
    const watch=result.entries.filter(e=>e.p.replaceAll('\\','/').endsWith('/'+marker)&&
      (!due.has(key(e.p))||due.get(key(e.p))<=now()));
    if(!watch.length)return result;
    running=true;
    try{
      const permissions=await sources.list(),can=watch.filter(e=>permissions.some(s=>grant(s)&&key(s.path)===key(e.root)));
      if(!can.length)return result;
      const known=new Set(result.entries.map(e=>key(e.p))),seen=await priorReceipts(dir),active=await readCatalog();
      for(const e of can){
        due.set(key(e.p),now()+1800000);
        try{
          const n=await processMarker(e,known,permissions,seen,active);
          if(n)result.recycled=(result.recycled||0)+n;
        }catch{result.recycleHeld=true}
      }
    }catch{result.recycleHeld=true}
    finally{running=false}
    return result;
  }
  async function log(){
    const folder=path.join(dir,'recycle');
    await io.mkdir(folder,{recursive:true});
    const st=await io.lstat(folder);
    if(!st.isDirectory()||st.isSymbolicLink())throw Error('回收目录不可用');
    const err=await shell.openPath(folder);if(err)throw Error(err);
  }
  return {scan,log,reset:()=>due.clear()};
}
module.exports={createCleanup,parse,validate,scanReferences,ageOk,priorReceipts};
