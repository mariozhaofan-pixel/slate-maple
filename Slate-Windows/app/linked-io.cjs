'use strict';
const fs=require('node:fs');
const io=fs.promises;
const path=require('node:path');
const slash=p=>path.resolve(p).replaceAll('\\','/');
const key=p=>slash(p).toLowerCase();
const within=(parent,item)=>key(parent)===key(item)||key(item).startsWith(key(parent)+'/');
function previousWatch(files,home){
  function read(file){
    const p=files.check(file),s=fs.lstatSync(p);
    if(!s.isFile() || s.size>2*1024*1024)throw Error('Invalid settings');
    return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
  }
  try{
    const doc=read(path.join(home,'.daoyantai.json'));
    if(!doc.watch || !doc.root || key(doc.root)!==key(files.library()))return null;
    const settings=read(path.join(doc.root,'.director','settings.json'));
    if(!settings.watch||key(doc.watch)!==key(settings.watch))return null;
    return {path:slash(doc.watch),since:Math.max(0,Number(settings.watchSince)||0)};
  }catch{return null;}
}
async function exportTray(rows,{files,sources,dialog,win,home,data}){
  if(!Array.isArray(rows)||!rows.length||rows.length>500)throw Error('请选择 1 到 500 个素材。');
  const names=new Set();
  const originals=rows.map(row=>{
    const src=files.check(row.path);
    const name=row.name;
    if(typeof name!=='string'||!/^\d+_[^/\\<>:"|?*\x00-\x1f]+$/u.test(name)||name.length>255||
        /[ .]$/.test(name)||path.extname(src).toLowerCase()!==path.extname(name).toLowerCase()||
        names.has(name.toLowerCase())||!fs.lstatSync(src).isFile()){
      throw Error('编号文件名无效、重复或原文件不可用。');
    }
    names.add(name.toLowerCase());return {src,name};
  });
  const pick=await dialog.showOpenDialog(win,{title:'选择导出位置，将新建一个编号副本文件夹',buttonLabel:'导出副本',
    defaultPath:home,properties:['openDirectory','createDirectory','dontAddToRecent']});
  if(pick.canceled||!pick.filePaths.length)return {count:0,dir:''};
  const base=slash(pick.filePaths[0]);
  if(!/^[a-z]:\//i.test(base)||!fs.statSync(base).isDirectory()||key(await io.realpath(base))!==key(base))throw Error('请选择本地真实文件夹。');
  const blocked=[data,files.library(),...(await sources.list()).filter(x=>x.kind==='folder').map(x=>x.path)];
  if(blocked.some(d=>within(d,base)))throw Error('请在素材库和授权来源之外选择导出目录，避免副本被重复索引。');
  const dir=await io.mkdtemp(path.join(base,'Slate-编号副本-'));
  let count=0;
  try{
    for(const row of originals){
      await io.copyFile(files.check(row.src),path.join(dir,row.name),fs.constants.COPYFILE_EXCL);
      count++;
    }
  }catch{throw Error('已导出 '+count+' 份副本至 '+dir+'，其余文件无法复制，请检查来源和磁盘空间。');}
  return {count,dir:slash(dir)};
}
module.exports={previousWatch,exportTray};

