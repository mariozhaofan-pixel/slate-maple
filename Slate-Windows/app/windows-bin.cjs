'use strict';
// This module lives in the main process. It exposes no renderer-selected file
// operation. Never fall back to permanently deleting a source or emptying a bin.
const fs=require('node:fs'),io=fs.promises,path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const key=p=>path.resolve(p).replaceAll('\\','/').toLowerCase();
const same=(a,b)=>a.ino===b.ino&&a.dev===b.dev&&a.size===b.size&&a.mtimeNs===b.mtimeNs;
const regular=async file=>{
  const st=await io.lstat(file,{bigint:true});
  if(!st.isFile()||st.isSymbolicLink()||st.size<=0n||!st.ino)throw Error('只处理有内容的普通文件');
  return st;
};
async function sha256(file){
  const h=createHash('sha256');
  for await(const chunk of fs.createReadStream(file))h.update(chunk);
  return h.digest('hex');
}
async function capacity(helper,drive){
  if(!/^[A-Z]$/.test(drive))throw Error('仅支持本地磁盘');
  const {stdout}=await run(helper,['--recycle-room',drive],{windowsHide:true,timeout:12000});
  const [sid,max,used]=stdout.trim().split('|');
  if(!/^S-1-\d+(?:-\d+)+$/.test(sid)||![+max,+used].every(n=>Number.isSafeInteger(n)&&n>=0)||!+max)
    throw Error('不能确认回收站配额');
  const bin=drive+':/$Recycle.Bin/'+sid;
  const info=await io.lstat(bin);
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('回收站目录不可用');
  return {bin,room:Math.max(0,+max-(+used)-Math.max(64*1024*1024,Math.ceil(+max*0.05)))};
}
function decodeInfo(buf){
  if(buf.length<26)return null;
  const version=Number(buf.readBigUInt64LE(0));
  if(version!==1&&version!==2)return null;
  const original=buf.toString('utf16le',version===1?24:28).split('\0',1)[0];
  if(!/^[a-z]:[\\/]/i.test(original))return null;
  return {original,bytes:buf.readBigUInt64LE(8)};
}
async function binReceipt(bin,file,expected){
  const names=(await io.readdir(bin)).filter(n=>/^\$I/i.test(n));
  for(const name of names){
    const target=path.join(bin,'$R'+name.slice(2));
    try{
      const st=await io.lstat(target,{bigint:true});
      if(!st.isFile()||st.isSymbolicLink()||!same(st,expected))continue;
      const info=path.join(bin,name);
      const size=await io.lstat(info);
      if(!size.isFile()||size.isSymbolicLink()||size.size>131072)continue;
      const row=decodeInfo(await io.readFile(info));
      if(row&&row.bytes===expected.size&&key(row.original)===key(file))return name;
    }catch{/* The shell may still be finalizing the receipt. */}
  }
  return null;
}
async function mkdirSafe(p){
  await io.mkdir(p,{recursive:true});
  const st=await io.lstat(p);
  if(!st.isDirectory()||st.isSymbolicLink())throw Error('记录目录异常');
}
async function prepareBin({helper,library,dir,drive,trashItem,check,roomProvider=capacity}){
  const {bin,room}=await roomProvider(helper,drive);
  // Keep a second link, never a second media copy, until the Shell confirms
  // the path, byte count and NTFS file ID in this account's Recycle Bin.
  const base=[path.join(library,'.director'),dir].find(p=>path.resolve(p).slice(0,1).toUpperCase()===drive);
  const protect=base?path.join(base,'recycle-guard'):null;
  const logs=path.join(dir,'recycle');
  if(protect)await mkdirSafe(protect);
  await mkdirSafe(logs);
  const log=path.join(logs,'回收记录-'+new Date().toISOString().slice(0,10)+'.jsonl');
  const append=entry=>io.appendFile(log,JSON.stringify({...entry,time:new Date().toISOString()})+'\n',{encoding:'utf8',mode:0o600});
  let remaining=room;
  return {log,room,async send(file,expected,reason,verify){
    const full=path.resolve(check(file));
    if(key(full)!==key(file)||full[0].toUpperCase()!==drive||!expected||!reason?.original||
        key(full)===key(reason.original))throw Error('来源校验未通过');
    const st=await regular(full);
    if(st.nlink!==1n||!same(st,expected))throw Error('文件已变化或存在其他链接');
    const budget=Number(st.size)+8192;
    if(budget>remaining)throw Error('回收站剩余配额不足');
    // On another local volume the only permitted staging location is the
    // enrolled derivative's own cache directory. No other project path is used.
    if(!protect&&!key(full).includes('/制作台账/_缓存/'))throw Error('未找到同卷的恢复保护目录');
    const id=randomUUID(),guard=path.join(protect||path.dirname(full),'.slate-'+id+'.hold');
    const record={id,path:full,bytes:Number(st.size),kind:reason.kind,source:reason.original,
      sha256:reason.sha256,sourceSha256:reason.sourceSha256,why:reason.why};
    if(!record.sha256||!record.sourceSha256)throw Error('缺少原件或衍生件校验');
    await append({...record,status:'准备',guard});
    await io.link(full,guard);
    let safe=false;
    try{
      if(!same(await regular(guard),st))throw Error('文件身份变化');
      await verify();
      if(!same(await regular(check(full)),st))throw Error('回收前文件已改变');
      await trashItem(full);
      if(fs.existsSync(full))throw Error('Windows 未接受回收');
      let receipt=await binReceipt(bin,full,st);
      if(!receipt){
        await new Promise(resolve=>setTimeout(resolve,170));
        receipt=await binReceipt(bin,full,st);
      }
      if(!receipt)throw Error('未找到可还原的回收站条目');
      remaining-=budget;
      await append({...record,receipt,status:'已回收'});
      safe=true;
      return receipt;
    }catch(error){
      // Restore exclusively: never overwrite a newly created file at that name.
      try{
        check(full);
        if(!fs.existsSync(full))await io.link(guard,full);
        safe=same(await regular(full),st);
      }catch{}
      await append({...record,status:safe?'保留原件':'需从保护目录恢复',guard:safe?undefined:guard,error:String(error.message).slice(0,300)});
      throw error;
    }finally{
      // Only the transient guard we created is ever unlinked.
      if(safe&&same(await regular(guard),st))await io.unlink(guard);
    }
  }};
}
module.exports={prepareBin,regular,same,sha256,binReceipt,decodeInfo,capacity};
