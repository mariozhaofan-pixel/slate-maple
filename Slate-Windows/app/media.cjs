'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');

const commands = new Set(['/usr/bin/sips','/usr/bin/avmediainfo','/usr/bin/afinfo','/usr/bin/mdls','/usr/bin/qlmanage']);
const videos = /\.(mp4|m4v|mov|webm|mkv|avi)$/i;
const documents = /\.(pdf|docx?|pages|rtf|xlsx)$/i;
const images = /\.(png|jpe?g|webp|heic|heif|gif|bmp|tiff?|avif)$/i;
const sounds = /\.(mp3|wav|m4a|aac|flac|ogg|aiff?)$/i;
// Local media only. Do not allow disguised HLS playlists, concat, or other external resources.
const input = ['-v','error','-protocol_whitelist','file','-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mp3,wav,aac,flac,ogg,aiff,image2,image2pipe,png_pipe,jpeg_pipe,gif,gif_pipe,apng,webp_pipe,webp_anim,bmp_pipe,tiff_pipe',
  '-max_pixels','100000000','-threads','2'];
const ok = (out='') => ({code:0,out,err:''});
function local(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p) || /^[\\/]{2}/.test(p) || /[\0\r\n]/.test(p) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/][^:]+$/i.test(p))) throw new Error('需要本地绝对路径');
  return path.normalize(p);
}

function run(binary, argv, signal, maxBytes) {
  signal.throwIfAborted();
  return new Promise((resolve,reject) => {
    const child=spawn(local(binary),argv,{windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],signal});
    const chunks=[];
    let size=0,err='';
    child.once('error',reject);
    child.stdout.on('data', b=>{
      size+=b.length;
      if (size>maxBytes) child.kill();
      else chunks.push(b);
    });
    child.stderr.on('data',b=>{if (err.length<2048) err+=b.toString('utf8').slice(0,2048)});
    child.once('close',code=>{
      if (code!==0 || size>maxBytes || size===0) reject(new Error(err.trim() || '无法解码媒体'));
      else resolve(Buffer.concat(chunks));
    });
  });
}
async function metadata(src, tools, signal) {
  const data=await run(tools.ffprobe,[...input,'-show_entries',
    'format=duration:stream=codec_type,width,height,duration:stream_disposition=attached_pic:stream_side_data=rotation:stream_tags=rotate',
    '-of','json','-i',src],signal,512*1024);
  const {streams=[],format={}}=JSON.parse(data.toString('utf8'));
  const video=streams.find(s=>s.codec_type==='video' && !s.disposition?.attached_pic);
  const sound=streams.some(s=>s.codec_type==='audio');
  let w=Number(video?.width),h=Number(video?.height);
  const rotation=Number(video?.side_data_list?.find(s=>s.rotation!=null)?.rotation ?? video?.tags?.rotate);
  if (Math.abs(rotation)%180===90) [w,h]=[h,w];
  const dur=[format.duration,video?.duration,...streams.map(s=>s.duration)].map(Number).find(n=>n>0&&Number.isFinite(n));
  return {w,h,sound,dur};
}

function report(cmd,{w,h,sound,dur}) {
  const lines=[];
  if (cmd==='/usr/bin/sips' && w && h) lines.push('pixelWidth: '+w,'pixelHeight: '+h);
  if (cmd==='/usr/bin/avmediainfo') {
    if (dur) lines.push('Duration: '+dur+' sec');
    if (w && h) lines.push('Presentation Dimensions: '+w+' x '+h,'Track 1: Video');
    if (sound) lines.push('Track '+(w?2:1)+': Sound');
  }
  if (cmd==='/usr/bin/afinfo' && sound && dur) lines.push('estimated duration: '+dur+' sec');
  if (cmd==='/usr/bin/mdls') {
    if (dur) lines.push('kMDItemDurationSeconds = '+dur);
    if (w && h) lines.push('kMDItemPixelWidth = '+w,'kMDItemPixelHeight = '+h);
  }
  if (!lines.length) throw new Error('未能读取媒体信息');
  return ok(lines.join('\n')+'\n');
}

async function shellThumbnail(src,tools,signal) {
  if (!tools.nativeImage?.createThumbnailFromPath) throw new Error('系统未提供该格式的预览');
  signal.throwIfAborted();
  let abort;
  try {
    const expire=new Promise((_,reject)=>{
      abort=()=>reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
    });
    const img=await Promise.race([tools.nativeImage.createThumbnailFromPath(src,{width:640,height:640}),expire]);
    if (img.isEmpty()) throw new Error('系统缩略图为空');
    return img.toPNG();
  } finally { signal.removeEventListener('abort',abort); }
}
async function thumbnail(src,tools,signal) {
  if (documents.test(src)) return shellThumbnail(src,tools,signal);
  if (!videos.test(src) && !images.test(src)) throw new Error('文件类型不支持缩略图');
  const decode=seek=>run(tools.ffmpeg,['-nostdin',...input,...(seek?['-ss',String(seek)]:[]),'-i',src,
    '-map','0:v:0','-frames:v','1','-an','-sn','-dn','-vf',
    "scale='min(iw,640)':'min(ih,640)':force_original_aspect_ratio=decrease,setsar=1",
    '-threads','2','-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1'],signal,4*1024*1024);
  if (videos.test(src)) {
    const meta=await metadata(src,tools,signal).catch(()=>null);
    if (meta?.dur) {
      try { return await decode(Math.min(3,meta.dur/2)); } catch { signal.throwIfAborted(); }
    }
  }
  try { return await decode(0); }
  catch (error) {
    if (!tools.nativeImage?.createThumbnailFromPath || !/\.(heic|heif|avif|webp)$/i.test(src)) throw error;
    return shellThumbnail(src,tools,signal);
  }
}

async function runMedia(cmd,args,tools) {
  try {
    if (!commands.has(cmd) || !Array.isArray(args) || !args.every(s=>typeof s==='string')) throw new Error('未知媒体命令或参数');
    const timed=AbortSignal.timeout(cmd==='/usr/bin/qlmanage'?14000:7500);
    const signal=tools.signal?AbortSignal.any([tools.signal,timed]):timed;
    signal.throwIfAborted();
    const src=local(args.at(-1));
    if (![images,videos,sounds,documents].some(rx=>rx.test(src))) throw new Error('不支持该文件类型');
    const st=await fs.stat(src);
    if (!st.isFile() || !st.size) throw new Error('媒体文件为空或无效');
    if (cmd!=='/usr/bin/qlmanage') return report(cmd,await metadata(src,tools,signal));
    if (args.length!==6 || args.slice(0,4).join(' ')!=='-t -s 640 -o') throw new Error('缩略图参数无效');
    const dest=path.join(local(args[4]),path.basename(src)+'.png');
    const png=await thumbnail(src,tools,signal);
    signal.throwIfAborted();
    if (png.length<24 || png.readUInt32BE(0)!==0x89504e47) throw new Error('无效的缩略图');
    // Never overwrite a preexisting file or follow a destination symlink.
    const file=await fs.open(dest,'wx');
    try { await file.writeFile(png); }
    catch (e) { await file.close().catch(()=>{}); await fs.unlink(dest).catch(()=>{}); throw e; }
    finally { await file.close(); }
    return ok();
  } catch (error) {
    return {code:1,out:'',err:String(error.message||error).slice(0,2048)};
  }
}
// Called only for registered video contact sheets. A filename and a declared
// grid alone must never authorize recycling a single frame. Estimate a seam at
// every expected tile boundary, comparing it with neighbouring interior edges.
async function matchesSheet(src,grid,ffmpeg){
  if(!ffmpeg||!Array.isArray(grid)||grid.length!==2||!grid.every(n=>Number.isInteger(n)&&n>=2&&n<=100))return false;
  const [cols,rows]=grid,w=cols*24,h=rows*20;
  const format=/\.png$/i.test(src)?'png_pipe':/\.webp$/i.test(src)?'webp_pipe':/\.jpe?g$/i.test(src)?'jpeg_pipe':null;
  if(!format)return false;
  try{
    const pixels=await run(ffmpeg,['-nostdin',...input,'-f',format,'-i',local(src),'-map','0:v:0','-frames:v','1',
      '-an','-sn','-dn','-vf','scale='+w+':'+h+':flags=area,format=gray','-threads','1','-f','rawvideo','pipe:1'],
      AbortSignal.timeout(8500),w*h);
    if(pixels.length!==w*h)return false;
    function seams(count,step,along,across,length){
      // Composite sheets may have letterboxing at the same offset on each row.
      const offsets=count>=4?[0,-1,1,-2,2,-3,3]:[0];
      return offsets.some(offset=>{
        let found=0;
        for(let line=1;line<count;line++){
          let edge=0,nearby=0,visible=0;
          for(let j=0;j<length;j++){
            const pos=(step*line+offset)*across+j*along;
            const delta=Math.abs(pixels[pos]-pixels[pos-across]);
            edge+=delta;
            nearby+=Math.abs(pixels[pos-3*across]-pixels[pos-4*across])+Math.abs(pixels[pos+3*across]-pixels[pos+2*across]);
            if(delta>13)visible++;
          }
          if(visible>length*.20&&edge>length*10&&edge>.80*nearby)found++;
        }
        return found>=Math.ceil((count-1)*(offset===0 ? .60 : .66));
      });
    }
    return seams(cols,24,w,1,h)&&seams(rows,20,1,w,w);
  }catch{return false}
}
module.exports={runMedia,matchesSheet};
