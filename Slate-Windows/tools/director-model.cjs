'use strict';
// This self-contained factory is shared by the Windows renderer and the local
// catalog upgrader. Only the bundled layout supplies executable regular expressions.
function createDirectorModel(layout) {
  const types=layout.types, byId=new Map(types.map(t=>[t.id,t]));
  const get=id=>byId.get(id)||null;
  const norm=x=>String(x??'').normalize('NFKC').trim().toLowerCase();
  const key=x=>String(x??'').replaceAll('\\','/').toLowerCase();
  const allowed=(id,kind)=>!!get(id)?.kinds.includes(kind);
  const cleanLabel=(v,n=80)=>typeof v==='string'&&v.trim().length<=n&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():'';
  const array=x=>Array.isArray(x)?x:[];
  const cleanNames=(v,n=24)=>[...new Set(array(v).slice(0,48).map(x=>cleanLabel(x,n)).filter(Boolean))];
  const part=n=>Number.isInteger(n)&&n>=0&&n<=9999?n:null;
  const regexes=layout.rules.map(r=>({...r,re:new RegExp(r.pattern,'i')}));
  const alias=(x,kind)=>{
    const d=norm(x).replace(/^(?:[0-9]{1,3}[a-z]?[\s._、-]+|[0-9]{1,2}(?=[\u3400-\u9fff]))/,'');
    return types.find(t=>t.kinds.includes(kind)&&t.aliases.some(a=>norm(a)===d))?.id;
  };
  function relative(v) {
    return typeof v==='string'&&v.length>0&&v.length<2048&&v.split('/').every(x=>
      x&&x!=='.'&&x!=='..'&&!/[<>:"\\|?*\u0000-\u001f]/.test(x)&&!/[ .]$/.test(x)&&
      !/^(?:con|prn|nul|aux|com\d|lpt\d)(?:\.|$)/i.test(x));
  }
  function manifest(data) {
    if(!data||data.schema!==layout.schema||!cleanLabel(data.name)||
      typeof data.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(data.id))return null;
    const paths=[],entries=new Map(),ambiguous=new Set();
    for(const [type,p] of Object.entries(data.paths||{})){
      if(get(type)&&relative(p))paths.push({type,dir:key(p)+'/'});
    }
    paths.sort((a,b)=>b.dir.length-a.dir.length);
    for(const e of array(data.entries).slice(0,10000)){
      if(!e||!relative(e.path)||!get(e.type))continue;
      const k=key(e.path);
      if(entries.has(k)||ambiguous.has(k)){ambiguous.add(k);entries.delete(k);continue}
      entries.set(k,{type:e.type,episode:part(e.episode),episodeEnd:part(e.episodeEnd),
        segment:part(e.segment),segmentEnd:part(e.segmentEnd),status:cleanLabel(e.status,40),
        characters:cleanNames(e.characters)});
    }
    return {id:data.id,name:cleanLabel(data.name),aliases:cleanNames(data.aliases,80),paths,entries};
  }
  function cnNumber(s) {
    if(!s)return null;
    const raw=String(s).replace(/[零〇一二两三四五六七八九]/g,c=>String('零一二三四五六七八九'.indexOf(c==='〇'?'零':c==='两'?'二':c)));
    if(/^\d+$/.test(raw))return part(Number(raw));
    let count=0,num=0;
    for(const c of raw){
      const unit=({十:10,百:100,千:1000})[c];
      if(unit){count+=(num||1)*unit;num=0}else num=Number(c);
    }
    return part(count+num);
  }
  const digit='[0-9零〇一二两三四五六七八九十百千]{1,6}';
  const range=unit=>new RegExp('(?:第\\s*|(?:^|[\\s_.\\-/]))('+digit+')(?:\\s*'+unit+'?\\s*(?:至|到|、|~|—|–|-)\\s*第?\\s*('+digit+'))?\\s*'+unit,'i');
  const epRE=range('集'),segRE=range('段');
  function parts(path) {
    const dirs=norm(path).split('/').reverse();
    const result={episode:null,segment:null};
    for(const d of dirs){
      for(const [id,reg,other] of [['episode',epRE,/(?:^|[\s_.-])(?:s\d{1,3}[_. -]*)?e(?:p(?:isode)?)?[_ .-]?(\d{1,4})(?!\d)/i],
        ['segment',segRE,/(?:^|[\s_.-])(?:seg(?:ment)?|part)[_ .-]?(\d{1,4})(?!\d)/i]]){
        if(result[id]!==null)continue;
        const hit=d.match(reg)||d.match(other);
        if(!hit)continue;
        result[id]=cnNumber(hit[1]);
        const end=cnNumber(hit[2]);
        if(end!==null&&end>result[id])result[id+'End']=end;
      }
    }
    return result;
  }
  function heading(text) {
    return String(text||'').slice(0,4096).replace(/^\uFEFF/,'').replace(/^---\s*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/,'')
      .split(/\r?\n/).map(s=>s.trim().replace(/^[# \t>*]+/,'')).find(s=>s.length&&s.length<=160&&!/^(!\[|<|---|\x60\x60\x60)/.test(s))||'';
  }
  function title(name,head='',type='doc') {
    if(!['script','prompt','handoff','index','shot','ledger','publish'].includes(type))return '';
    const stem=String(name||'').replace(/\.[^.]+$/,'');
    const fromName=stem.match(/^[\s_0-9.-]*《([^《》]{1,64})》/)||
      stem.match(/^_?([^_《》]{1,30})_{1,2}第[\d零〇一二三四五六七八九十至到–—-]+集/);
    const title=fromName?.[1]||heading(head).match(/^《([^《》]{1,64})》/)?.[1]||'';
    return cleanLabel(title.replace(/_/g,'：').trim(),64);
  }
  const fallback=it=>it.kind==='video'?(it.cat==='ref'?'refvideo':['clip','final'].includes(it.cat)?it.cat:
    Number.isFinite(it.dur)?it.dur<=31?'clip':'final':'inbox'):
    it.kind==='image'?(['char','scene','ref'].includes(it.cat)?it.cat:'inbox'):
    it.kind==='doc'?'doc':it.kind==='audio'?'audio':'inbox';
  function classify(it,opts={}) {
    const {kind}=it,raw=(opts.relative||it.name||'').replaceAll('\\','/'),path=key(raw);
    const dirs=norm(raw).split('/'),stem=dirs.pop().replace(/\.[^.]+$/,'');
    const list=opts.manifest,entry=list?.entries?.get(path);
    const rule=(field,value)=>regexes.find(r=>r.kind===kind&&r.field===field&&r.re.test(value))?.type;
    const pos=parts(raw);
    const pack=(type,via,extra={})=>({type,via,manual:false,status:'',...pos,...extra});
    if(entry&&allowed(entry.type,kind)){
      for(const k of ['episode','segment']){
        if(entry[k]!==null){pos[k]=entry[k];delete pos[k+'End']}
        if(entry[k+'End']!==null&&pos[k]!==null&&entry[k+'End']>pos[k])pos[k+'End']=entry[k+'End'];
      }
      return pack(entry.type,'项目清单',{status:entry.status,...(entry.characters.length?{characters:entry.characters}:{})});
    }
    if(kind==='doc'&&/\.(?:srt|vtt|ass)$/i.test(raw))return pack('subtitle','字幕格式');
    if(kind==='doc'&&/\.prompt$/i.test(raw))return pack('prompt','提示词格式');
    if(kind==='doc'&&/\.edl$/i.test(raw))return pack('ledger','剪辑清单');
    if(kind==='doc'&&/\.fountain$/i.test(raw))return pack('script','剧本格式');
    const direct=rule('stem',stem);
    if(direct)return pack(direct,'文件名');
    if(kind==='video'&&dirs.some(d=>/第[零〇一二三四五六七八九十百两0-9]+段/.test(d))&&dirs.some(d=>/成片|原片|生成片段/.test(d)))return pack('clip','分段目录');
    const mapped=list?.paths?.filter(m=>allowed(m.type,kind)&&path.startsWith(m.dir))||[];
    if(mapped.length&&mapped[0].dir!==mapped[1]?.dir)return pack(mapped[0].type,'项目目录');
    for(let i=dirs.length-1;i>=0;i--){
      const hit=alias(dirs[i],kind);
      if(hit&&!['audio','doc','inbox'].includes(hit))return pack(hit,'目录');
    }
    const legacy=rule('dirs',dirs.join('/'));
    if(legacy)return pack(legacy,'旧目录');
    if(kind==='doc'&&opts.head){
      const h=heading(opts.head);
      const t=rule('stem',h);
      if(t)return pack(t,'文档标题');
      const top=String(opts.head).slice(0,3500);
      if(/(?:^|\n)#{1,4}\s*(?:总目录索引|项目总索引|全剧总目录)/.test(top))return pack('index','文档标题');
      if(/(?:^|\n)#{1,4}\s*(?:生图提示词|分段提示词|视频提示词|提交提示词|正向提示词)/.test(top))return pack('prompt','文档标题');
      if(/(?:^|\n)(?:#{1,4}\s*)?(?:第[一二三四五六七八九十0-9]+场|[0-9]+[-–][0-9]+[ .、\t]|(?:INT|EXT)\.)/im.test(top))return pack('script','剧本格式');
    }
    return pack(fallback(it),'基础分类');
  }
  function search(info) {
    const t=get(info?.type);if(!t)return '';
    const words=[t.label,...t.aliases,info.status||''];
    for(const [part,unit] of [['episode','集'],['segment','段']]){
      const n=info[part],end=info[part+'End'];
      if(!Number.isInteger(n))continue;
      const last=end>n&&end-n<100?end:n;
      for(let i=n;i<=last;i++)words.push('第'+i+unit,'第'+String(i).padStart(2,'0')+unit);
    }
    return words.join(' ');
  }
  return {types,get,manifest,layout,allowed,relative,parts,title,heading,classify,search,alias,fallback};
}
module.exports={createDirectorModel};
