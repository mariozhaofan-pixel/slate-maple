'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {Readable} = require('node:stream');
const origin = 'slate-app://local';
const page = origin + '/index.html';
const resources = new Map([['/index.html','text/html'],['/library.js','text/javascript'],['/renderer.js','text/javascript']]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data: blob: slate-media:; media-src blob: slate-media:; connect-src blob: slate-media:; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
const mime = Object.fromEntries(Object.entries({
  'image/jpeg':'jpg jpeg','image/png':'png','image/webp':'webp','image/gif':'gif','image/bmp':'bmp',
  'image/avif':'avif','image/heic':'heic heif','image/tiff':'tiff tif',
  'video/mp4':'mp4 m4v','video/quicktime':'mov','video/webm':'webm','video/x-matroska':'mkv','video/x-msvideo':'avi',
  'audio/mpeg':'mp3','audio/wav':'wav','audio/mp4':'m4a','audio/aac':'aac','audio/flac':'flac','audio/ogg':'ogg oga','audio/aiff':'aiff aif'
}).flatMap(([value,extensions])=>extensions.split(' ').map(k=>[k,value])));
function parseRange(value,size){
  if (!value) return {start:0,end:size-1};
  const m=/^bytes=(\d*)-(\d*)$/i.exec(value);
  if(!m || (!m[1] && !m[2])) return null;
  const start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
  const end=m[1] && m[2]?Math.min(Number(m[2]),size-1):size-1;
  return start<=end && start<size ? {start,end}:null;
}
function deny(status=403){return new Response(null,{status});}
async function mediaResponse(request,check,mapleMedia){
  let fd;
  try{
    const url = new URL(request.url);
    if(!['GET','HEAD'].includes(request.method))return deny();
    let file,size;
    if(url.host==='maple'){
      if(!mapleMedia || url.username || url.password || url.search || url.hash ||
         !/^\/[a-f0-9]{48}$/.test(url.pathname))return deny();
      ({file,fd,size}=mapleMedia(url.pathname.slice(1)));
    }else if(url.host==='local'){
      file=check(decodeURIComponent(url.pathname.slice(1)));
    }else return deny();
    const type=mime[path.extname(file).slice(1).toLowerCase()];
    if(typeof type!=='string')return deny(415);
    if(fd===undefined){
      const stat=await fs.promises.stat(file);
      if(!stat.isFile())return deny(404);
      size=stat.size;
    }
    const range=request.headers.get('Range');
    const part=parseRange(range,size);
    if(!part) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
    const {start,end}=part;
    const headers={'Content-Type':type,'Content-Length':String(end-start+1),'Accept-Ranges':'bytes','Cache-Control':'no-store',
       'Access-Control-Allow-Origin':origin,'X-Content-Type-Options':'nosniff'};
    if(range) headers['Content-Range']='bytes '+start+'-'+end+'/'+size;
    let body=null;
    if(size && request.method!=='HEAD'){
      const stream=fs.createReadStream(file,{fd,start,end,highWaterMark:128*1024});
      fd=undefined; // Stream closes the verified file descriptor.
      body=Readable.toWeb(stream,{strategy:{highWaterMark:2}});
    }
    return new Response(body,{status:range?206:200,headers});
  } catch(e){return deny(e.code==='ENOENT'?404:403);}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}
function serve(protocol,check,mapleMedia){
  protocol.handle('slate-app',async request=>{
    const url = new URL(request.url);
    if(url.host!=='local'||!resources.has(url.pathname)||request.method!=='GET')return deny();
    return new Response(await fs.promises.readFile(path.join(__dirname,url.pathname.slice(1))),{headers:{
      'Content-Type':resources.get(url.pathname)+'; charset=utf-8','Content-Security-Policy':csp,
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  });
  protocol.handle('slate-media',req=>mediaResponse(req,check,mapleMedia));
}
module.exports = {serve,page,mediaResponse,parseRange};
