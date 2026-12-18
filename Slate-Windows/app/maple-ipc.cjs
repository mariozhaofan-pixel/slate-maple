'use strict';
// Private capability bridge. No Slate file grants, renderer-supplied paths or shell.
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');

const python = path.join(require('node:os').homedir(),'AppData','Local','Programs','Python','Python312','python.exe');
const index = 'D:/MAPLE声音索引';
const bridge = index+'/engine/slate_bridge.py';
const roots = ['D:/BaiduNetdiskDownload/MAPLE音效库',index+'/export',index+'/混音'];
const asset = v=>typeof v==='string' && /^[0-9a-f]{20}$/.test(v);
const capability = v=>typeof v==='string' && /^[a-f0-9]{48}$/.test(v);
const audio = /\.(wav|mp3|m4a|aac|flac|ogg|aiff?)$/i;
const between = (v,min,max)=>Number.isFinite(v) && v>=min && v<=max;
const record = o=>o!==null && typeof o==='object' && Object.getPrototypeOf(o)===Object.prototype;
const only = (o,fields)=>record(o) && Object.keys(o).every(k=>fields.includes(k));
const list = (v,max,check)=>Array.isArray(v) && v.length>=1 && v.length<=max &&
  Object.keys(v).length===v.length && Array.from(v).every(check);

function validate(op,d) {
  const checkSearch = {
    q:v=>typeof v==='string' && v.length<=500,
    premium:v=>typeof v==='boolean',
    group:v=>typeof v==='string' && v.length<=80,
    role:v=>typeof v==='string' && v.length<=80,
    review:v=>['any','pending','verified'].includes(v),
    voice:v=>['any','yes','no'].includes(v),
    limit:v=>Number.isInteger(v) && between(v,1,120),
    offset:v=>Number.isInteger(v) && between(v,0,1e7),
    similar:v=>v==='' || asset(v),
    minimum:v=>between(v,0,1e7),
    maximum:v=>v===null || between(v,0,1e7)
  };
  if(!record(d))return false;
  switch(op){
    case 'status': return only(d,[]);
    case 'search': return Object.entries(d).every(([k,v])=>Object.hasOwn(checkSearch,k)&&checkSearch[k](v));
    case 'prepare': {
      if(Object.hasOwn(d,'ids'))return only(d,['ids']) && list(d.ids,64,asset);
      if(typeof d.combo!=='string'||!/^0[1-7]$/.test(d.combo))return false;
      if(['full','stems'].includes(d.mode))return only(d,['combo','mode']);
      return ['solo','omit'].includes(d.mode) && only(d,['combo','mode','slot']) &&
        Number.isInteger(d.slot) && between(d.slot,1,[0,2,2,3,4,3,2,4][Number(d.combo)]);
    }
    case 'render':return only(d,['layers']) && list(d.layers,8,row=>
      only(row,['id','gain','offset','cut','end']) && asset(row.id) &&
      between(row.gain===undefined?0:row.gain,-60,12) &&
      between(row.offset===undefined?0:row.offset,0,60) &&
      between(row.cut===undefined?0:row.cut,0,1e7) &&
      (row.end==null || (Number.isFinite(row.end)&&row.end>(row.cut||0)&&row.end<=1e7)));
    case 'drag':return only(d,['tokens']) && list(d.tokens,64,capability);
    case 'reveal':return only(d,['token']) && capability(d.token);
    default:return false;
  }
}

function fail(message='声音请求参数无效'){
  throw Object.assign(Error(message),{code:'EINVAL'});
}

// New requests may reconnect, but never replay a render after an uncertain failure.
function connection(start,timeout){
  let child, next=0;
  const requests=new Map();
  function stop(proc,message){
    if(!proc || child!==proc)return;
    child=null;
    for(const req of requests.values()){
      clearTimeout(req.timer);
      req.reject(Error(message));
    }
    requests.clear();
    proc.stdin.destroy();
    if(proc.exitCode==null && !proc.killed)proc.kill();
  }
  function open(){
    const proc=start(python,['-I','-B','-X','utf8','-u',bridge],{
      shell:false,windowsHide:true,cwd:index,stdio:['pipe','pipe','ignore']
    });
    child=proc;
    const ended=()=>stop(proc,'本机 MAPLE 声音索引未连接，请检查 Python 3.12 和本机索引后重试');
    for(const src of [proc,proc.stdin,proc.stdout])src.on('error',ended);
    proc.once('exit',ended);
    proc.once('close',ended);
    proc.stdout.once('end',ended);
    let buf='';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data',chunk=>{
      if(child!==proc)return;
      buf+=chunk;
      while(true){
        const pos=buf.indexOf('\n');
        if((pos<0?buf.length:pos)>16*1024*1024)return stop(proc,'声音索引响应过大');
        if(pos<0)return;
        const line=buf.slice(0,pos);
        buf=buf.slice(pos+1);
        let msg;
        try{msg=JSON.parse(line);}catch{return stop(proc,'声音索引响应格式错误');}
        const req=requests.get(msg?.id);
        if(!req || !(record(msg.result)||typeof msg.error==='string'))return stop(proc,'声音索引应答异常');
        requests.delete(msg.id);
        clearTimeout(req.timer);
        if(typeof msg.error==='string')req.reject(Error(msg.error.slice(0,300)||'声音操作失败'));
        else req.resolve(msg.result);
      }
    });
    return proc;
  }
  function send(op,data){
    if(requests.size>=32)fail('声音索引繁忙，请稍后重试');
    const line=JSON.stringify({id:++next,op,data})+'\n';
    if(Buffer.byteLength(line)>65536)fail();
    const proc=child||open();
    return new Promise((resolve,reject)=>{
      // The reader serves lines sequentially. Do not interrupt an active render for a later search.
      const budget=timeout || (op==='render'||op==='prepare'?180000:30000);
      const deadline=Math.max(Date.now(),...[...requests.values()].map(r=>r.deadline))+budget;
      const timer=setTimeout(()=>stop(proc,'本机声音索引响应超时，请重试'),Math.max(1,deadline-Date.now()));
      requests.set(next,{resolve,reject,timer,deadline});
      try{proc.stdin.write(line,'utf8');}catch{stop(proc,'本机声音索引连接已断开');}
    });
  }
  return {send,close:()=>stop(child,'声音窗口已关闭')};
}

const fingerprint=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
const unavailable=()=>fail('声音文件已变动或不可用，请重新选择');
function createMaple({drag,reveal,start=spawn,timeout,locations=roots}){
  const allowed=locations.map(dir=>path.resolve(dir));
  const client=connection(start,timeout);
  const tokens=new Map();
  let closed=false;
  function verify(input){
    if(typeof input!=='string'||!path.isAbsolute(input)||!audio.test(input)||
       /^(?:[/\\]{2})/.test(input)||/[<>:"|?*\x00-\x1f]/.test(input.slice(2)) ||
       input.split(/[/\\]/).some(p=>p.endsWith('.')||p.endsWith(' ')||/\.asar$/i.test(p)))unavailable();
    const file=path.normalize(input);
    const root=allowed.find(dir=>file.startsWith(dir+path.sep));
    if(!root)unavailable();
    let here=root;
    for(const name of ['',...path.relative(root,file).split(path.sep)]){
      if(name)here=path.join(here,name);
      if(fs.lstatSync(here).isSymbolicLink())unavailable();
    }
    if(fs.realpathSync.native(file)!==file)unavailable();
    const stat=fs.statSync(file,{bigint:true});
    if(!stat.isFile()||stat.nlink!==1n||!stat.size)unavailable();
    return {file,signature:fingerprint(stat)};
  }
  function ticket(row){
    if(!record(row))unavailable();
    const entry=verify(row.path);
    const token=randomBytes(24).toString('hex');
    if(tokens.size>=4096)tokens.delete(tokens.keys().next().value);
    tokens.set(token,entry);
    return {token,url:'slate-media://maple/'+token,name:typeof row.name==='string'?path.basename(row.name):path.basename(entry.file),duration:row.duration};
  }
  function locate(token){
    const entry=tokens.get(token);
    if(!entry)fail('试听凭据已失效，请重新选择声音');
    if(verify(entry.file).signature!==entry.signature)unavailable();
    return entry.file;
  }
  function media(token){
    const file=locate(token);
    const fd=fs.openSync(file,'r');
    try{
      const stat=fs.fstatSync(fd,{bigint:true});
      if(stat.nlink!==1n||fingerprint(stat)!==tokens.get(token).signature)unavailable();
      return {file,fd,size:Number(stat.size)};
    }catch(e){fs.closeSync(fd);throw e;}
  }
  async function request(op,data={}){
    if(closed || !validate(op,data))fail();
    try{
      if(op==='drag'){drag(data.tokens.map(locate));return true;}
      if(op==='reveal'){reveal(locate(data.token));return true;}
      const result=await client.send(op,data);
      if(closed)fail('声音窗口已关闭');
      if(op==='prepare'||op==='render'){
        if(!list(result.files,64,record))fail('没有可用的声音文件');
        return {...result,files:result.files.map(ticket)};
      }
      if(Object.hasOwn(result,'files'))fail();
      return result;
    }catch(e){
      if(e.code && e.code!=='EINVAL')unavailable();
      throw e;
    }
  }
  return {request,media,close(){closed=true;tokens.clear();client.close();}};
}
module.exports={createMaple};
