'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {openVideo} = require('../app/video-frames.cjs');
const ffmpeg = path.resolve(__dirname,'../build/media/ffmpeg.exe');
const ffprobe = path.resolve(__dirname,'../build/media/ffprobe.exe');
const tools = {ffmpeg,ffprobe};
const skip = !fs.existsSync(ffmpeg) || !fs.existsSync(ffprobe);
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'视频 测试 '));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'样本 & 1.mp4');
  execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=12',
    '-f','lavfi','-i','sine','-t','3','-c:v','mpeg4',file],{windowsHide:true});
  return file;
}
const call = {start_seconds:1,end_seconds:3,frames:{fps:2}};
test('video_read returns silent ordered JPEGs with source crop before resize',{skip},async t => {
  const video = await openVideo(fixture(t),tools);
  const {read,...meta} = video;
  assert.deepEqual(meta,{duration_seconds:3,width:320,height:180,source_fps:12,has_audio:false});
  const {frames} = await read({...call,frames:{fps:2,crop:{x:10,y:20,width:200,height:100},size:{width:100,height:100}}});
  assert.deepEqual(frames.map(f=>f.timestamp_seconds),[1,1.5,2,2.5]);
  assert.equal(new Set(frames.map(f=>f.image_url)).size,4);
  for (const frame of frames) {
    assert.match(frame.image_url,/^data:image\/jpeg;base64,/);
    const input = Buffer.from(frame.image_url.split(',')[1],'base64');
    const shape = execFileSync(ffprobe,['-v','error','-show_entries','stream=width,height','-of','csv=p=0','pipe:0'],{input,windowsHide:true});
    assert.equal(shape.toString().trim(),'100,50');
  }
  const short = await read({start_seconds:1.01,end_seconds:1.02,frames:{fps:1,size:{width:2560,height:1440}}});
  assert.equal(short.frames.length,1);
  const input = Buffer.from(short.frames[0].image_url.split(',')[1],'base64');
  assert.equal(execFileSync(ffprobe,['-v','error','-show_entries','stream=width,height','-of','csv=p=0','pipe:0'],{input,windowsHide:true}).toString().trim(),'1280,720');
  assert.equal((await read({...call,end_seconds:7})).frames.length,4);
});
test('video_read rejects bad requests, concurrent budget overflow and source changes',{skip},async t => {
  const file = fixture(t);
  const video = await openVideo(file,tools);
  for (const frames of [{fps:0},{fps:Infinity},{fps:'1'},{fps:1,crop:{x:0,y:0,width:321,height:1}},{fps:1,size:{width:-1,height:4}}]) {
    await assert.rejects(video.read({...call,frames}),{code:'VIDEO_INVALID'});
  }
  await assert.rejects(video.read({...call,frames:{fps:7}}),{code:'VIDEO_LIMIT'});
  const results = await Promise.allSettled([1,2,3].map(()=>video.read({...call,frames:{fps:6}})));
  assert.deepEqual(results.map(r=>r.value?.frames.length || r.reason.code),[12,12,'VIDEO_LIMIT']);
  const second = await openVideo(file,tools);
  fs.appendFileSync(file,'changed');
  await assert.rejects(second.read(call),{code:'VIDEO_CHANGED'});
  fs.writeFileSync(file,'ffconcat version 1.0\nfile fake.mp4\n');
  await assert.rejects(openVideo(file,tools),{code:'VIDEO_DECODE'});
  await assert.rejects(openVideo('https://invalid.example/sample.mp4',tools),{code:'VIDEO_INVALID'});
});