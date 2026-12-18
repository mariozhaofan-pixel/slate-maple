'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');

function fail(code, message) {
  return Object.assign(new Error(message), {code});
}
function check(valid) {
  if (!valid) throw fail('VIDEO_INVALID', '视频或取帧参数无效');
}
const decodeError = () => fail('VIDEO_DECODE', '无法解析视频或取帧超时');
const changed = () => fail('VIDEO_CHANGED', '源视频已变更或不可用，请重新选择');

// fd: uses the inherited seekable stdin. No filename or other protocol is available
// to nested demuxers. Exclude playlists, image sequences and concat scripts.
const input = ['-v','error','-protocol_whitelist','fd',
  '-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,mpeg,mpegts,asf',
  '-max_pixels','40000000','-threads','2','-i','fd:'];

function run(exe, fd, args, cap) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {windowsHide:true, stdio:[fd,'pipe','ignore']});
    const chunks = [];
    let length = 0;
    function stop() {
      child.kill();
      reject(decodeError());
    }
    const timer = setTimeout(stop, 20000);
    child.on('error', () => reject(decodeError()));
    child.stdout.on('error', stop);
    child.stdout.on('data', data => {
      length += data.length;
      if (length > cap) return stop();
      chunks.push(data);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0 || !length || length > cap) return reject(decodeError());
      resolve(Buffer.concat(chunks));
    });
  });
}

function signature(stat) {
  check(stat.isFile() && stat.size > 0n);
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
}
function local(p) {
  return typeof p === 'string' && path.isAbsolute(p) && !/^[\\/]{2}/.test(p)
    && (process.platform !== 'win32' || /^[a-z]:[\\/][^:]+$/i.test(p));
}

function plan(call, meta) {
  const {start_seconds:start,end_seconds:until,frames} = call || {};
  const {fps,size,crop} = frames || {};
  check([start,until,fps].every(Number.isFinite) && start >= 0 && until > start
    && start < meta.duration_seconds && fps >= 0.000001 && fps <= 1000);
  const end = Math.min(until,meta.duration_seconds);
  const timestamps = [];
  for (let i=0; i<=12; i++) {
    const t = start + i/fps;
    if (t >= end || (i && end-t <= Number.EPSILON*Math.max(1,end)*2)) break;
    timestamps.push(t);
  }
  let {width:w,height:h} = meta;
  const filters = ['fps=fps='+fps+':start_time=0:round=up:eof_action=pass'];
  if (crop != null) {

    const {x,y} = crop;
    check(Object.keys(crop).length === 4 && [x,y,crop.width,crop.height].every(Number.isSafeInteger)
      && x >= 0 && y >= 0 && crop.width > 0 && crop.height > 0
      && x+crop.width <= w && y+crop.height <= h);
    w = crop.width;
    h = crop.height;
    filters.push('crop='+[w,h,x,y].join(':')+':exact=1');
  }
  if (size != null) check([size.width,size.height].every(v => Number.isSafeInteger(v) && v > 0));
  const scale = Math.min(1280/w,1280/h,(size?.width ?? w)/w,(size?.height ?? h)/h);
  filters.push('scale='+Math.max(1,Math.round(scale*w))+':'+Math.max(1,Math.round(scale*h)), 'setsar=1');
  return {timestamps,filters:filters.join(',')};
}

async function openVideo(file, {ffmpeg,ffprobe}) {
  check([file,ffmpeg,ffprobe].every(local));
  let identity;
  async function readFile(exe, args, cap) {
    const handle = await fs.open(file,'r').catch(() => {throw changed();});
    try {
      const sig = signature(await handle.stat({bigint:true}));
      if (identity && sig !== identity) throw changed();
      identity = sig;
      const bytes = await run(exe,handle.fd,args,cap).catch(() => {throw decodeError();});
      const current = await fs.stat(file,{bigint:true}).catch(() => {throw changed();});
      if (signature(current) !== sig || signature(await handle.stat({bigint:true})) !== sig) throw changed();
      return bytes;
    } finally {
      await handle.close();
    }
  }
  const raw = await readFile(ffprobe,[...input,'-select_streams','V:0','-show_entries',
    'format=duration:stream=index,width,height,duration,avg_frame_rate,r_frame_rate:stream_side_data=rotation',
    '-of','json'],65536);
  const info = JSON.parse(raw);
  const stream = info.streams?.[0];
  check(Number.isSafeInteger(stream?.index));
  const duration_seconds = Number(stream.duration) || Number(info.format?.duration);
  const rate = value => {
    const [a,b] = String(value).split('/');
    return Number(a)/Number(b);
  };
  const source_fps = rate(stream.avg_frame_rate) || rate(stream.r_frame_rate);
  let {width,height} = stream;
  check([width,height].every(v => Number.isSafeInteger(v) && v>0) && width*height<=40000000
    && [duration_seconds,source_fps].every(v => Number.isFinite(v) && v>0));
  const rotation = stream.side_data_list?.find(item => item.rotation != null)?.rotation || 0;
  if (Math.abs(rotation)%180 === 90) [width,height] = [height,width];
  const meta = {duration_seconds,width,height,source_fps,has_audio:false};
  let budget = 24;
  async function read(call) {
    const {timestamps,filters} = plan(call,meta);
    const count = timestamps.length;
    if (count>12 || count>budget) throw fail('VIDEO_LIMIT','单次最多读取 12 帧，每个任务最多 24 帧');
    budget -= count;
    const bytes = await readFile(ffmpeg,['-nostdin','-ss',call.start_seconds.toFixed(6),...input,
      '-map','0:'+stream.index,'-an','-sn','-dn','-map_metadata','-1','-vf',filters,
      '-frames:v',String(count),'-c:v','mjpeg','-q:v','4','-threads','1','-f','image2pipe','pipe:1'],count*4*1024*1024);
    const frames = [];
    const marker = Buffer.from([255,217]);
    for (let p=0; p<bytes.length;) {
      const end = bytes.indexOf(marker,p);
      if (end<0 || bytes[p]!==255 || bytes[p+1]!==216 || frames.length>=count) throw decodeError();
      frames.push({timestamp_seconds:timestamps[frames.length],image_url:'data:image/jpeg;base64,'+bytes.toString('base64',p,end+2)});
      p = end+2;
    }
    return {frames};
  }
  return {...meta,read};
}
module.exports = {openVideo};