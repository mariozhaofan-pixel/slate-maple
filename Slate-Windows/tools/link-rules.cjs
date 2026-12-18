'use strict';

// Embedded in the page. Only consider directory names within the active grant.
function linkTokens(it) {
  const norm = x => String(x||'').normalize('NFKC').toLowerCase().trim();
  const path = it.sourcePath.replaceAll('\\','/'), root = it.sourceRoot.replaceAll('\\','/').replace(/\/+$/,'');
  // A grant for one file conveys no context about neighbouring directories.
  const dirs = path.toLowerCase().startsWith(root.toLowerCase()+'/')
    ? [root.split('/').pop(), ...path.slice(root.length+1).split('/').slice(0,-1)].map(norm) : [];
  const stem = norm(it.name.replace(/\.[^.]+$/,''));
  // Retain the original mixed tokens too, e.g. 夜航x纸上星河 and Jasmin转横屏.
  const words = s => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean).flatMap(w=>
    [w,...(w.match(/[a-z0-9]{2,}/g)||[]),w.replace(/\d+$/,'')]);
  const folder = new Set(dirs.flatMap(d=>[d,...words(d)]));
  const file = new Set([stem,...words(stem)]);
  return {norm,dirs,stem,words,folder,file};
}

// Read-only hint for local rules and AI. Never grants write permission or confirms a role.
function linkGuess(it,tokens) {
  const empty={project:null,chars:[],explicit:false};
  if(!it.sourcePath || !it.sourceRoot || !it.name)return empty;
  const {norm,folder,file,dirs,words}=tokens||linkTokens(it);
  const ignore = /^(?:新角色|新项目|待分类|其他|人物|场景|角色|角色板|素材|参考|男主角?|女主角?|男配|女配|主角|未命名|未知|第?[一二三四五六七八九十0-9]+[集段]?|image|video|download|test|img|untitled)$/;
  const aliases=entry=>String(entry.aka||'').split(/[、,，/;；|\n]/);
  const hit=(text,from)=> {
    const v=norm(text);
    return v.length>=2 && !ignore.test(v) && from.has(v);
  };
  const projects=(S.set?.projs||[]).filter(p=>p.id && p.id!=='other');
  const matching=from=>{
    const direct=projects.filter(p=>hit(p.name,from)||hit(p.dir,from));
    return direct.length ? direct : projects.filter(p=>aliases(p).some(a=>hit(a,from)));
  };
  const context=matching(folder);
  const candidates=context.length ? context : matching(file);
  if(candidates.length>1)return empty;
  const project=candidates[0]?.id||null;
  // Do not treat the project folder itself as an actor (e.g. a namesake project).
  const projectNames=new Set(candidates.flatMap(p=>[p.name,p.dir,...aliases(p)]).map(norm));
  const castFolders=new Set(dirs.filter(d=>!projectNames.has(d)).flatMap(d=>[d,...words(d)]).filter(w=>!projectNames.has(w)));
  const names=(S.set?.chars||[]).filter(c=>c.name && !ignore.test(norm(c.name)));
  const hits=new Map();
  for(const person of names) {
    if(person.proj && project && person.proj!==project)continue;
    for(const name of [person.name,...aliases(person)]){
      if(!hit(name,file) && !hit(name,castFolders))continue;
      const token=norm(name);
      if(!hits.has(token)) hits.set(token,new Set());
      hits.get(token).add(person);
    }
  }
  const matched=new Set();
  for(const group of hits.values()){
    const options=[...group];
    const scoped=project ? options.filter(p=>p.proj===project) : [];
    const unique=scoped.length ? scoped : options;
    if(unique.length===1)matched.add(unique[0]);
  }
  const people=[...matched];
  const inferred=new Set(people.map(c=>c.proj).filter(id=>projects.some(p=>p.id===id)));
  if(inferred.size>1)return empty;
  return {project:project||[...inferred][0]||null,chars:[...new Set(people.map(p=>p.name))],explicit:!!project};
}

function inferLinkedMetadata(it) {
  if (!it.sourcePath || !it.sourceRoot || it.localOnly || it.missing || it.linkRemoved ||
      it.lock || it.cok || it.proj || it.cat!=='inbox' || it.tags?.length || it.chars?.length ||
      it.desc || it.label || it.bad || (it.offlineBatch && it.offlineBatch!=='folder-initial')) return;
  const tokens=linkTokens(it);
  const {dirs,stem,words,folder,file}=tokens;
  const {project,chars,explicit}=linkGuess(it,tokens);
  const tags=[];
  if(it.kind==='image'){
    const cues=[
      ['ref',/道具|参考图?|參考圖?|色卡|海报|封面|服饰|服装|标志|标识|场景\+道具|^(?:logo|props?|references?)$/],
      ['scene',/场景|場景|内景|外景|布景|景观|背景|环境|^(?:scenes?|landscapes?|backgrounds?)$/],
      ['char',/角色板?|定妆|人设|肖像|人物|^(?:portraits?|characters?)$/]
    ];
    const detect=s=>s==='新角色' ? undefined : cues.find(([,re])=>re.test(s))?.[0];
    const kind = detect(stem) || words(stem).map(detect).find(Boolean) ||
      [...dirs].reverse().map(detect).find(Boolean) || (chars.length ? 'char' : null);
    if(kind)it.cat=kind;
    for(const keyword of ['角色板','定妆','三视图','四视图','全身','半身','特写','正面','侧面','背面','海报','场景','道具','服装','封面','参考图']){
      if(stem.includes(keyword)||folder.has(keyword))tags.push(keyword);
    }
  }
  const cast=it.cat==='char'||it.kind==='video';
  if(cast)it.chars=chars;
  if(project&&(explicit||cast))it.proj=project;
  const ep=[...folder,...file].find(w=>/^第[零〇一二三四五六七八九十百两0-9]{1,6}集$/.test(w));
  if(ep)tags.unshift(ep);
  if(tags.length)it.tags=tags.slice(0,8);
}

module.exports=function linkRules(html){
  if(html.includes('function inferLinkedMetadata('))return html;
  const start=html.indexOf('function linkInitialCategory(it){');
  const end=html.indexOf('function linkRefresh(it){',start);
  const anchor='function ruleOnly(it){if(it.lock)return;';
  if(start<0||end<start||html.split(anchor).length!==2||!html.includes("if(mode==='index')ruleOnly(it);"))
    throw Error('Linked classification anchor changed');
  html=html.slice(0,start)+'function linkInitialCategory(it){ruleOnly(it)}\n'+html.slice(end);
  return html.replace(anchor,()=>[inferLinkedMetadata,linkTokens,linkGuess].join('\n')+'\n'+anchor+'inferLinkedMetadata(it);');
};
