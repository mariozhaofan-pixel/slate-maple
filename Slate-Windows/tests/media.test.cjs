'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {runMedia}=require('../app/media.cjs');
function tool(name) {
  const exe=process.platform==='win32'?name+'.exe':name;
  return [process.env[name.toUpperCase()], ...process.env.PATH.split(path.delimiter).map(d=>path.join(d,exe))].find(p=>p&&fs.existsSync(p));
}
const tools={ffmpeg:tool('ffmpeg'),ffprobe:tool('ffprobe')};
const invoke=(cmd,...args)=>runMedia('/usr/bin/'+cmd,args,tools);
let dir,pic,video,audio,webm;
function fixture(output,...args) {
  execFileSync(tools.ffmpeg,['-nostdin','-loglevel','error','-f','lavfi','-i',...args,output],{windowsHide:true});
}
before(()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'Slate 测试 & 媒体-'));
  pic=path.join(dir,'画面 %01d & (大图).png');
  video=path.join(dir,'灯光 片段.mp4');
  audio=path.join(dir,'仅声音.mp4');
  webm=path.join(dir,'空镜.webm');
  fixture(pic,'color=red:s=2400x1200','-frames:v','1','-update','1');
  fixture(video,'color=blue:s=320x240:r=12:d=1','-c:v','mpeg4');
  fixture(audio,'sine=duration=2','-c:a','aac');
  fixture(webm,'color=red:s=120x200:r=5:d=0.6','-c:v','libvpx-vp9');
});
after(()=>{if(dir) fs.rmSync(dir,{recursive:true,force:true,maxRetries:4})});
test('image probe and avatar-compatible png output, unicode and shell metacharacters',async()=>{
  const p=await invoke('sips','-g','pixelWidth','-g','pixelHeight',pic);
  assert.equal(p.code,0,p.err);
  assert.match(p.out,/pixelWidth: 2400\npixelHeight: 1200/);
  const thumb=await invoke('qlmanage','-t','-s','640','-o',dir,pic);
  assert.equal(thumb.code,0,thumb.err);
  const b=fs.readFileSync(pic+'.png');
  assert.deepEqual([b.readUInt32BE(16),b.readUInt32BE(20)],[640,320]);
});
test('audio-only MP4, duration and metadata',async()=>{
  const m=await invoke('avmediainfo',audio);
  assert.equal(m.code,0,m.err);
  assert.match(m.out,/Track 1: Sound/); assert.doesNotMatch(m.out,/Video/);
  assert.match((await invoke('afinfo',audio)).out,/estimated duration: 2(?:\.\d+)? sec/);
  assert.match((await invoke('mdls','-name','kMDItemDurationSeconds',audio)).out,/kMDItemDurationSeconds = 2/);
});
test('video dimensions, duration, webm and race-safe thumbnails',async()=>{
  const m=await invoke('avmediainfo',video);
  assert.equal(m.code,0,m.err);
  assert.match(m.out,/Duration: 1 sec\nPresentation Dimensions: 320 x 240\nTrack 1: Video/);
  const render=f=>invoke('qlmanage','-t','-s','640','-o',dir,f);
  const [a,b,c]=await Promise.all([render(video),render(video),render(webm)]);
  assert.equal(a.code+b.code,1,a.err+b.err);
  assert.equal(c.code,0,c.err);
  assert.equal(fs.readFileSync(webm+'.png').readUInt32BE(16),120);
});
test('unsupported commands, invalid media, remote paths and abort',async()=>{
  const bad=path.join(dir,'无效.mp4');
  fs.writeFileSync(bad,'#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:1,\nhttp://127.0.0.1:1/v.ts');
  assert.notEqual((await invoke('avmediainfo',bad)).code,0);
  assert.notEqual((await invoke('qlmanage','-t','-s','640','-o',dir,bad)).code,0);
  assert.equal(fs.existsSync(bad+'.png'),false);
  assert.notEqual((await invoke('avmediainfo','https://example.com/f.mp4')).code,0);
  assert.notEqual((await invoke('avmediainfo','//localhost/abc/f.mp4')).code,0);
  assert.notEqual((await invoke('osascript',video)).code,0);
  assert.notEqual((await runMedia('/usr/bin/sips',[pic],{...tools,signal:AbortSignal.abort()})).code,0);
});
