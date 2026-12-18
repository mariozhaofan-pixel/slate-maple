'use strict';

// Renderer access is limited to explicitly selected paths and the local
// pointer. Never trust paths in a portable library's settings or index.
const node = require('node:fs');
const io = node.promises;
const path = require('node:path');
const {allowed}=require('./sources.cjs');
const slash = value => value.replaceAll('\\', '/');
const key = value => slash(value).toLowerCase();
const same = (a,b) => key(a) === key(b);
const inside = (dir,p) => same(dir,p) || key(p).startsWith(key(dir) + '/');
const inspect = p => node.lstatSync(p,{throwIfNoEntry:false});
const types = s => ({isFile:s.isFile(), isDirectory:s.isDirectory(), isSymbolicLink:s.isSymbolicLink()});
const media = /\.(?:png|jpe?g|webp|heic|heif|gif|bmp|tiff?|avif|mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|aiff?|txt|md|pdf|docx?|pages|json|srt|rtf|csv|xlsx)$/i;
function fail(code,detail) {
  throw Object.assign(new Error(code + ': ' + detail),{code});
}
function absolute(p) {
  if(typeof p!=='string' || !/^[a-z]:[\\/]/i.test(p) ||
      p.slice(2).split(/[\\/]/).some(s=>/[<>:"|?*\x00-\x1f]|[ .]$/.test(s) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(s))) {
    fail('EINVAL','需要有效的本地盘符路径');
  }
  return slash(path.resolve(p));
}
// Check existing components, including the parent chain of a path we are
// about to create. A dangling junction must not pass as an absent file.
function verify(p,write=false) {
  let current=p, first=true, exists=false;
  for (;;) {
    const st=inspect(current);
    if (st) {
      if(st.isSymbolicLink()) fail('EACCES','请直接选择原始目录，不支持符号链接或联接');
      if(first && write && st.isFile() && st.nlink>1) fail('EACCES','不能改写硬链接文件');
      if(!exists) {
        if(!same(node.realpathSync.native(current),current)) fail('EACCES','目录重定向或短路径被拒绝');
        exists=true;
      }
    }
    const parent=slash(path.dirname(current));
    if(same(parent,current)) break;
    current=parent;
    first=false;
  }
}
function createFiles({home,defaultLibrary,userData,shell}) {
  home=absolute(home);
  const pointer=home+'/.daoyantai.json', privateDir=userData && absolute(userData);
  const overlap=(a,b)=>inside(a,b)||inside(b,a);
  const denied=()=>fail('EACCES','原件为只读，仅可在素材库内修改索引');
  const isPointer=p=>same(p,pointer) || same(p,pointer+'.tmp');
  const isBackup=p=>same(path.dirname(p),home) && /^\.daoyantai\.json\.bak-\d{10,16}$/i.test(path.basename(p));
  const roster=p=>same(path.dirname(p),home+'/Downloads') && /^Slate 名[单單](?:-\d+)?\.json$/i.test(path.basename(p));
  let lib=absolute(defaultLibrary), chosen='';
  let dirs=new Set(), files=new Set(), legacyDirs=new Set();
  const temporaryDirs=new Set(), temporaryFiles=new Set();
  function scoped(p) {
    if(p.length<=3 || inside(p,home) || (privateDir && overlap(p,privateDir)) || isPointer(p) || isBackup(p))
      fail('EACCES','请选择独立的本地素材文件夹或文件');
  }
  function readPointer(p) {
    if(node.statSync(p).size>65536) fail('EINVAL','素材库配置过大');
    return JSON.parse(node.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
  }
  // Only the library root is restored from the legacy pointer. A watch path
  // in the pointer or in portable settings never constitutes authorization.
  scoped(lib);
  try {
    verify(pointer);
    const root=absolute(readPointer(pointer).root);
    scoped(root);
    lib=root;
  } catch { /* First launch or invalid pointer: let the UI offer recovery. */ }

  function validateSource(raw,allowMissing=false) {
    const p=absolute(raw);
    scoped(p);
    if(overlap(p,lib)) fail('EACCES','授权位置不能与素材库重叠');
    verify(p);
    const st=allowMissing ? inspect(p) : node.lstatSync(p);
    if(st && !st.isDirectory() && !st.isFile()) fail('EACCES','请选择普通文件或文件夹');
    return p;
  }
  function setSources(entries) {
    const nextDirs=new Set(), nextFiles=new Set(), nextLegacy=new Set();
    for(const entry of entries) {
      if(!entry || !['folder','file'].includes(entry.kind)) fail('EINVAL','授权类型无效');
      const p=validateSource(entry.path,true), st=inspect(p);
      if(st && (entry.kind==='folder' ? !st.isDirectory() : !st.isFile()))
        fail('EACCES','授权位置的类型已改变');
      if(entry.kind==='folder' && entry.legacy) nextLegacy.add(key(p));
      else (entry.kind==='folder'?nextDirs:nextFiles).add(key(p));
    }
    dirs=nextDirs; files=nextFiles; legacyDirs=nextLegacy;
    temporaryDirs.clear(); temporaryFiles.clear();
  }
  function grant(raw,purpose) {
    const p=absolute(raw);
    scoped(p);verify(p);
    const st=node.lstatSync(p);
    if(purpose==='library'){
      if(!st.isDirectory())fail('ENOTDIR','请选择素材库文件夹');
      chosen=p;
    } else if(st.isDirectory()) temporaryDirs.add(key(p));
    else if(st.isFile()) temporaryFiles.add(key(p));
    else fail('EACCES','请选择普通文件或文件夹');
    return p;
  }
  const cache=p=>key(p).startsWith(key(lib)+'/.director/') ? key(p).slice(lib.length+11) : '';
  const thumb=p=>/^thumbs\/[\w-]{1,100}\.png$/.test(cache(p));
  const tempDir=p=>/^tmp\/[\w-]{1,100}$/.test(cache(p));
  const temp=p=>/^tmp\/[\w-]{1,100}\/[^/]+\.png$/.test(cache(p));
  const json=p=>/^(?:index|settings)\.json$/.test(cache(p));
  const jsonTmp=p=>/^(?:index|settings)\.json\.tmp$/.test(cache(p));
  const cacheDir=p=>same(p,lib+'/.director') || /^(?:tmp|thumbs)$/.test(cache(p)) || tempDir(p);
  function check(raw,write=false) {
    const p=absolute(raw);
    const special=isPointer(p)||isBackup(p)||roster(p);
    if(privateDir && inside(privateDir,p)) denied();
    if(write) {
      if(!special && !cacheDir(p) && !json(p) && !jsonTmp(p) && !thumb(p) && !temp(p)) denied();
    } else if(!special && !inside(lib,p) && !(chosen && inside(chosen,p)) &&
       !files.has(key(p)) && !temporaryFiles.has(key(p)) &&
       !Array.from(dirs).some(d=>inside(d,p)) && !Array.from(temporaryDirs).some(d=>inside(d,p))) {
      // A migrated watch grant only covers the root and its direct media
      // files. An independent, explicit file or recursive grant wins above.
      const root=legacyDirs.has(key(p));
      if(!root && !(legacyDirs.has(key(path.dirname(p))) && allowed(path.basename(p),true)))
        fail('EACCES','路径未授权，请重新选择目录');
      const st=inspect(p);
      if(st && (root ? !st.isDirectory() : !st.isFile())) denied();
    }
    verify(p,write);
    return p;
  }
  async function stat(raw) {
    const s=await io.lstat(check(raw));
    return {...types(s),size:s.size,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs,birthtimeMs:s.birthtimeMs};
  }
  async function rename(from,to) {
    const a=check(from,true), b=check(to,true);
    if(same(b,pointer) && same(a,pointer+'.tmp')) {
      const ptr=readPointer(a), root=absolute(ptr.root);
      scoped(root);verify(root);
      const switching=!same(root,lib);
      if(switching) {
        if(!same(root,chosen)) fail('EACCES','未选择此素材库');
        if([...dirs,...files,...legacyDirs].some(p=>overlap(root,p))) fail('EACCES','新素材库不能与授权位置重叠');
        if(!node.lstatSync(root).isDirectory()) fail('ENOTDIR','请选择素材库目录');
      }
      if(ptr.watch) fail('EACCES','请通过授权列表管理监控目录');
      await io.rename(a,b);
      if(switching) { lib=root;chosen='';setSources([]); }
      return;
    }
    if((json(b) && same(a,b+'.tmp')) || (thumb(b) && temp(a))) {
      if(!node.lstatSync(a).isFile())denied();
      return io.rename(a,b);
    }
    denied();
  }
  const api={
    async readFile(raw,enc) {
      const p=check(raw);
      if(enc && !['utf8','utf-8','base64'].includes(enc)) fail('EINVAL','不支持的编码');
      const data=await io.readFile(p,enc||null);
      return typeof data==='string'?data:new Uint8Array(data);
    },
    async writeFile(raw,data) {
      const p=check(raw,true);
      if(roster(p)) {
        await io.mkdir(path.dirname(p),{recursive:true});
        return io.writeFile(check(p,true),data,{flag:'wx'});
      }
      if(!same(p,pointer+'.tmp') && !thumb(p) && !temp(p) && !jsonTmp(p)) denied();
      await io.writeFile(p,data,{flag:'w'});
    },
    async appendFile(raw,data) {
      const p=check(raw,true);
      if(!temp(p)) denied();
      await io.appendFile(p,data);
    },
    async readdir(raw) {
      const p=check(raw);
      if(files.has(key(p)) || temporaryFiles.has(key(p))) denied();
      let entries=await io.readdir(p,{withFileTypes:true});
      if(legacyDirs.has(key(p)) && !Array.from(dirs).some(d=>inside(d,p)))
        entries=entries.filter(d=>d.isFile() && allowed(d.name,true));
      return entries.map(d=>({name:d.name,...types(d)}));
    },
    stat,lstat:stat,
    async exists(raw) { return !!inspect(check(raw)); },
    async mkdir(raw,opts) {
      const p=check(raw,true);
      if(!cacheDir(p))denied();
      await io.mkdir(p,{recursive:!!opts?.recursive});
    },
    async rm(raw,opts) {
      const p=check(raw,true);
      if(tempDir(p) && opts?.recursive) {
        // Delete only the PNGs created by our thumbnail worker. Never
        // recursively remove unknown files, even inside a stale cache.
        if(!inspect(p) && opts?.force)return;
        const entries=await io.readdir(p,{withFileTypes:true});
        const children=entries.map(e=>{
          const f=check(p+'/'+e.name,true);
          if(!e.isFile() || !temp(f))denied();
          return f;
        });
        for(const file of children)await io.unlink(file);
        return io.rmdir(p);
      }
      if(!temp(p) && !thumb(p)) denied();
      return io.rm(p,{force:!!opts?.force,recursive:false});
    },
    async rmdir(raw) {
      const p=check(raw,true);
      if(!tempDir(p)) denied();
      await io.rmdir(p);
    },
    rename,
    async copyFile(from,to) {
      const a=check(from), b=check(to,true);
      if(!isBackup(b) || !same(a,pointer)) denied();
      await io.copyFile(a,b,node.constants.COPYFILE_EXCL);
    },
    async realpath(raw) { return check(await io.realpath(check(raw))); }
  };
  return {
    grant,check,library:()=>lib,setSources,validateSource,fs:api,
    shell:{
      async openPath(raw) {
        const p=check(raw);
        if(!(await io.stat(p)).isDirectory() && !media.test(p)) fail('EACCES','只允许打开素材文件和文件夹');
        const message=await shell.openPath(path.normalize(p));
        if(message) fail('EIO',message);
        return '';
      },
      async showItemInFolder(raw) { shell.showItemInFolder(path.normalize(check(raw))); },
      async trashItem() { denied(); }
    }
  };
}
module.exports={createFiles};

