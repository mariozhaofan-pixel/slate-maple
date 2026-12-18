'use strict';

// Only resolved catalogue names become hints, never source directories.
function castContext(it,fresh=false){
  const g=linkGuess(it);
  const project=it.lock?it.proj:(g.explicit?g.project:fresh?null:it.proj);
  const id=project&&project!=='other'&&projOf(project)?project:null;
  const roster=S.set.chars.filter(c=>!id||!c.proj||c.proj===id);
  const names=g.chars.filter(n=>roster.some(c=>c.name===n));
  const hint=(id?'已确定项目为「'+projOf(id).name+'」。':'')+
    (names.length?'本机索引提示角色「'+names.join('、')+'」，仅供核对，不代表实际出镜。':'');
  return {id,roster,names,hint};
}
function castMatch(input,entries){
  const norm=v=>String(v??'').normalize('NFKC').trim().toLowerCase();
  const key=norm(input);
  if(!key||/^(?:男主角?|女主角?|男配角?|女配角?|主角|新角色|未命名|其他|未知)$/.test(key))return null;
  const hits=entries.filter(c=>[c.name,...String(c.aka||'').split(/[、,，/;；|\n]/)].some(s=>norm(s)===key));
  return hits.length===1?hits[0]:null;
}
function matchChar(input,roster=S.set.chars){
  return castMatch(input,roster)?.name||null;
}
function matchProj(input){
  const ps=S.set.projs||[];
  return ps.find(p=>p.id===input)?.id||castMatch(input,ps)?.id||
    castMatch(input,ps.filter(p=>p.dir).map(p=>({id:p.id,name:p.dir})))?.id||'other';
}
module.exports=function castTransform(html){
  const marker='/* Slate project hints v1 */';
  if(html.includes(marker))return html;
  function replace(from,to){
    if(html.split(from).length!==2)throw Error('Cast anchor not unique: '+from);
    html=html.replace(from,()=>to);
  }
  function replaceLine(from,to){
    const i=html.indexOf(from);
    if(i<0)throw Error('Missing cast anchor: '+from);
    replace(html.slice(i,html.indexOf('\n',i)),to);
  }
  if(!html.includes('function linkGuess('))throw Error('Cast hints require link-rules');
  replaceLine('function matchChar(n)',[marker,castContext,castMatch,matchChar].join('\n'));
  replaceLine('function matchProj(v)',String(matchProj));
  for(const start of ['async function vision(it,target,precise){','async function textAsk(it){']){
    replace(start,start+'const ctx=castContext(it,true);');
  }
  const promptRoster='$'+'{rosterText()}';
  if(html.split(promptRoster).length!==3)throw Error('Unexpected roster count');
  html=html.replaceAll(promptRoster,'$'+'{ctx.hint}\n$'+'{rosterText(ctx.roster)}')
    .replaceAll("baseOf(it.orig||it.name)","baseOf(String(it.name||it.orig||'').replaceAll('\\\\','/'))");
  replace('it.cat=cat;it.proj=matchProj(r.proj)', 'it.cat=cat;it.proj=castContext(it,true).id||matchProj(r.proj)');
  replaceLine(' const ch=[...new Set((Array.isArray(r.chars)'," const ctx=castContext(it);\n const ch=[...new Set([...(Array.isArray(r.chars)?r.chars:[]),...ctx.names].map(n=>matchChar(n,ctx.roster)).filter(Boolean))];");
  // Visual guesses stay suggestions unless they match an actual reference.
  replace('if(!confirmed(it))it.chars=ch;', "if(!confirmed(it)){if(it.kind==='image'||it.kind==='video'){it.chars=[];setSug(it,ch)}else it.chars=ch}");
  replace('const guess=it.chars;try{await identify','const guess=it.sug||[];try{await identify');
  replace('catch(e){it.chars=[];setSug(it,guess);','catch(e){if(!confirmed(it)){it.chars=[];setSug(it,guess)}');
  replace('refSheets(maxSheets,firstProj){let cs=S.set.chars.filter','refSheets(maxSheets,roster){let cs=roster.filter');
  replaceLine(' const cap=maxSheets*9;if(cs.length>cap)'," const cap=maxSheets*9;if(cs.length>cap)cs=cs.slice(0,cap);");
  replace('const blobs=[];for(let i=0;i<cells.length;', 'const shown=new Set(),blobs=[];for(let i=0;i<cells.length;');
  replace('if(bm){const k=Math.min(504/bm.width','if(bm){shown.add(name);const k=Math.min(504/bm.width');
  replace('SHEET.sig=sig;SHEET.blobs=blobs;return SHEET','Object.assign(SHEET,{sig,blobs,shown});return {sig,blobs,shown}');
  replace('if(sig===SHEET.sig&&SHEET.blobs.length)return SHEET;', 'if(sig===SHEET.sig&&SHEET.blobs.length)return {...SHEET};');
  replace('guess=[]){const withRef=new Set(S.set.chars.filter',[
    'guess=[]){const ctx=castContext(it),roster=ctx.roster;',
    'guess=[...new Set([...guess,...ctx.names].map(n=>matchChar(n,roster)).filter(Boolean))];',
    'const rank=c=>guess.includes(c.name)?0:ctx.id&&c.proj===ctx.id?1:2;',
    'roster.sort((a,b)=>rank(a)-rank(b));',
    'const withRef=new Set(roster.filter'].join('\n '));
  replace('refSheets(Math.min(3,(maxCount||2)-1),it.proj)','refSheets(Math.min(3,(maxCount||2)-1),roster)');
  replace('asked=true;const noRef=S.set.chars.filter(c=>!withRef.has(c.name))','asked=true;maybe=guess.filter(n=>!sh.shown.has(n));const noRef=roster.filter(c=>!sh.shown.has(c.name))');
  replace("matchChar(m?.name||''),cf=+m?.conf||0;if(!nm||cf<.6)continue;if(withRef.has(nm)", "matchChar(m?.name||'',roster),cf=+m?.conf||0;if(!nm||cf<.6||cf>1)continue;if(sh.shown.has(nm)");
  replace('it.chars=[...new Set(sure)];setSug(it,maybe)', 'if(!confirmed(it)&&castContext(it).id===ctx.id){it.chars=[...new Set(sure)];setSug(it,maybe)}');
  return html;
};
