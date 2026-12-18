'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const layout=require('../tools/slate-layout.json');
const m=require('../tools/director-model.cjs').createDirectorModel(layout);
const {supported}=require('../app/sources.cjs');
const item=(relative,kind='doc',extra={})=>m.classify({name:relative.split('/').at(-1),kind},{relative,...extra});
test('shared taxonomy recognizes old and new director layouts and filename priority',()=>{
  assert.equal(m.types.length,new Set(m.types.map(t=>t.id)).size);
  for(const ext of Object.values(layout.extensions).flat())assert(supported('sample.'+ext),ext);
  for(const [rel,type,kind] of [
    ['00_总目录索引.md','index'],['剧本/第02集.markdown','script'],['第八集_接续.md','handoff'],
    ['制作记录/第07段_生图提示词.MD','prompt'],['导演项目层/编译卡/01.md','shot'],
    ['导演项目层/项目规则.md','rules'],['声音参考/声线索引.md','ledger'],['字幕/ar.srt','subtitle'],
    ['03_制作记录/首图.prompt','prompt'],['提示词/镜头.edl','ledger'],['稿件.fountain','script'],
    ['资产图/人物/甲.png','char','image'],['01_角色板/军装.png','char','image'],['资产图/道具/钟.jpg','prop','image'],
    ['资产图/场景/街口.jpg','scene','image'],['成片/补镜_Seedance原片_v4.mp4','clip','video'],
    ['成片/第01集/第02段_v3/原始.mp4','clip','video'],['成片/第02段_粗拼.mov','final','video'],
    ['生成片段/06.mp4','clip','video'],['音频/音色/甲.wav','voice','audio'],['声音参考/第02集/乙.mp3','voice','audio'],
    ['音频/音效/树叶.wav','sfx','audio'],['配乐/间奏.m4a','music','audio']]){
    assert.equal(item(rel,kind).type,type,rel);
  }
  assert.equal(item('01.md','doc',{head:'# 正向提示词\n内容'}).type,'prompt');
  assert.deepEqual(m.parts('S01E03/第十一段/甲.png'),{episode:3,segment:11});
  const d=item('剧本/第01-02集_剧本.md');
  assert.equal(d.episode,1);assert.equal(d.episodeEnd,2);
  assert.match(m.search(d),/第02集/);assert.match(m.search(d),/剧本/);
  assert.equal(m.title('《潮汐》_第01集_剧本.md','','script'),'潮汐');
});
test('manifest entries only match precise visible relative paths of compatible kinds',()=>{
  const data={id:'f2936511-7a5b-41c0-b17c-7683d2991e40',name:'影片',schema:layout.schema,aliases:['老片名'],paths:{prop:'配件',char:'../越界'},entries:[
    {path:'配件/图.png',type:'scene',status:'待核',characters:['甲'],episode:2,segment:4},
    {path:'录音.wav',type:'prop'},{path:'../外部.md',type:'script'},{path:'C:/越界.md',type:'script'}]};
  assert.equal(m.manifest({...data,schema:'typo'}),null);
  const manifest=m.manifest(data);
  assert.equal(manifest.paths.length,1);assert.equal(manifest.entries.size,2);
  const d=item('配件/图.png','image',{manifest});
  assert.equal(d.type,'scene');assert.deepEqual(d.characters,['甲']);assert.equal(d.segment,4);
  assert.equal(item('配件/图二.png','image',{manifest}).type,'prop');
  assert.equal(item('录音.wav','audio',{manifest}).type,'audio');
  assert.equal(m.relative('a/../b'),false);assert.equal(m.relative('a\\b'),false);
  assert.equal(m.relative('a/b:stream'),false);assert.equal(m.relative('aux.txt'),false);
});
