/* Director controls are transient. The index is edited only through Slate's edit paths. */
const directorView=(()=>{
  const filters={project:'all',versions:'',media:false,type:'',episode:'',segment:'',expanded:false,fromBar:false};
  const bar=$('#director-bar');
  const documents=['index','script','handoff','prompt','ledger'];
  const media=['char','scene','prop','clip','final','voice'];
  const scope=()=>S.view==='doc'?'doc':S.view==='recent'?(filters.media?'media':'all'):S.view==='inbox'?'all':'media';
  const ungrouped=()=>S.view==='recent'||S.view==='home';
  const base=it=>ungrouped()?(!filters.media||it.kind!=='doc'):it.cat===S.view;
  const infoLabel=(it,info)=>directorModel.get(info.type)?.label||CAT[it.cat]?.name||'待分类';
  const hasPart=n=>Number.isSafeInteger(n)&&n>=0;
  const partEnd=(a,b)=>hasPart(b)&&b>a?b:a;
  const rangeLabel=(a,b,unit)=>hasPart(a)?'第'+a+(partEnd(a,b)>a?'–'+b:'')+unit:'';
  const partLabel=info=>[rangeLabel(info.episode,info.episodeEnd,'集'),rangeLabel(info.segment,info.segmentEnd,'段')].filter(Boolean).join(' ');
  function includesPart(info,key,value){
    if(!value)return true;
    const a=info?.[key],b=partEnd(a,info?.[key+'End']);
    return hasPart(a)&&+value>=a&&+value<=b;
  }
  // Reserve two slots for "all" and a numeric jump. Very long filenames/ranges
  // contribute their endpoints only. Matching always uses the full interval.
  const optionLimit=98;
  function addParts(set,a,b){
    if(!hasPart(a))return;
    b=partEnd(a,b);
    if(b-a>=optionLimit){
      set.more=true;set.add(a);set.add(b);return;
    }
    if(set.size>optionLimit){set.more=true;return}
    for(let n=a;n<=b;n++)set.add(n);
  }
  const increment=(o,k)=>{o[k]=(o[k]||0)+1};
  function reset(project=S.proj){
    Object.assign(filters,{project,versions:'',media:false,type:'',episode:'',segment:'',expanded:false,fromBar:false});
  }
  function clearSelection(){
    S.sel.clear();S.last=null;S.limit=300;$('#scroll').scrollTop=0;
    if(S.open)renderDrawer(null);
  }
  function project(id){
    if(id!==S.proj&&filters.fromBar)S.view='recent';
    clearTimeout(qT);$('#q').value='';S.q='';S.aiHits=null;S.char=null;
    S.proj=id;reset(id);clearSelection();
  }
  function navigate(){
    filters.type='';filters.media=false;filters.versions='';filters.expanded=false;filters.fromBar=false;
    if(S.view==='home')reset();
    S.last=null;if(S.open)renderDrawer(null);
  }
  // A render shares one scan for the sidebar, scope counts, project chips, cast and grid.
  // No snapshot survives a render. A background classification can change rows in place.
  let frame=null;
  function compute(){
    if(filters.project!==S.proj||isHome())reset();
    const counts=Object.create(null),types=Object.create(null),projects=Object.create(null);
    const episodes=new Set(),segments=new Set(),items=[],roles=[];
    const hits=S.aiHits?new Map(S.aiHits.map((id,n)=>[id,n])):null;
    const search=hits?i=>hits.has(i.id):S.q?localCastFilter(S.q):null;
    const home=isHome();
    let episodePresent=false,segmentPresent=false;
    counts.recent=0;
    for(const it of S.items){
      const here=inProj(it);
      const info=here&&!home?directorInfo(it):null;
      const sameEpisode=includesPart(info,'episode',filters.episode);
      const sameSegment=includesPart(info,'segment',filters.segment);
      if(info){
        addParts(episodes,info.episode,info.episodeEnd);
        if(sameEpisode){
          episodePresent=true;addParts(segments,info.segment,info.segmentEnd);
          if(sameSegment)segmentPresent=true;
        }
      }
      if(search&&!search(it))continue;
      if(S.view==='doc'&&it.kind==='doc'&&filters.versions){
        const archive=/历史版本|历史剧本|已退回|已搁置|存档|备份|_旧版/.test((info?.status||'')+' '+it.name);
        if((filters.versions==='old')!==archive)continue;
      }
      if(!home&&base(it)&&it.cat!=='inbox')increment(projects,projOf(it.proj)?it.proj:'other');
      if(!here||!sameEpisode||!sameSegment)continue;
      counts.recent++;increment(counts,it.cat);
      if(home)continue;
      increment(types,info.type);
      if(!base(it)||(filters.type&&info.type!==filters.type))continue;
      if(S.view==='char'){
        roles.push(it);
        if(S.char&&!(S.char==='_ask'?it.sug?.length:S.char==='_none'?!it.chars.length:it.chars.includes(S.char)))continue;
      }
      items.push(it);
    }
    // Removed or re-indexed sources must not leave an invisible active selector.
    if(filters.episode&&!episodePresent){filters.episode=filters.segment='';return compute()}
    if(filters.segment&&!segmentPresent){filters.segment='';return compute()}
    const k=S.sort;
    items.sort(hits?(a,b)=>hits.get(a.id)-hits.get(b.id):k==='ord'?(a,b)=>ordKey(b)-ordKey(a):(a,b)=>(b[k]||0)-(a[k]||0));
    return {items,counts,types,projects,roles,episodes,segments};
  }
  function snapshot(){return frame||compute()}
  function renderFrame(fn){
    const old=frame;frame=compute();
    try{
      if(S.sel.size){
        const ids=new Set(frame.items.map(i=>i.id));
        for(const id of S.sel)if(!ids.has(id))S.sel.delete(id);
        if(!ids.has(S.last))S.last=null;
      }
      fn();
    }finally{frame=old}
  }
  function refreshItem(it){
    if(mapleView.active)return;
    renderFrame(()=>{
      const list=frame.items;
      if(!isHome()){
        const shown=!!$('#grid .card[data-id="'+CSS.escape(it.id)+'"]');
        const index=list.indexOf(it);
        if(shown!==(index>=0&&index<S.limit))renderGrid();
        else if(shown)paintCard(it);
        if(S.view==='char')renderRail();
        if(!$('#bulk').hidden)renderBulk();
      }
      renderNav();renderTop();
    });
  }
  function projectsRow(pc){
    const all=projs(),fold=all.length>5;
    const current=projOf(S.proj);
    const list=[{id:'all',name:'全部项目'},...(current?[current]:[]),
      ...(!fold||filters.expanded?all.filter(p=>p.id!==S.proj):[])];
    const more=fold?`<button class="pj" data-projects aria-expanded="${filters.expanded}">${icon('dots',15)}${filters.expanded?'收起':'切换项目'}</button>`:'';
    const chip=p=>`<button class="pj${S.proj===p.id?' on':''}" data-p="${esc(p.id)}" style="--pc:${esc(p.c||'#fff')}" title="${esc(p.name)}${p.id!=='all'&&p.id!=='other'?' · 右键管理':''}">${p.c?'<i></i>':''}<span class="dir-pname">${esc(p.name)}</span>${p.id!=='all'&&pc[p.id]?`<span class="c">${pc[p.id]}</span>`:''}</button>`;
    const n=current?2:1;
    return list.slice(0,n).map(chip).join('')+more+list.slice(n).map(chip).join('')+
      `<button class="pj add" data-padd title="新增一个项目">${icon('plus',13)}新项目</button>`;
  }
  function partSelect(key,values,unit){
    if(!values.size)return '';
    const active=filters[key];
    const list=[...values].sort((a,b)=>a-b).slice(0,optionLimit);
    if(active&&!list.includes(+active)){if(list.length===optionLimit)list.pop();list.push(+active);list.sort((a,b)=>a-b)}
    const options=list.map(n=>`<option value="${n}"${String(n)===active?' selected':''}>第${n}${unit}</option>`).join('');
    const jump=values.more||values.size>optionLimit?`<option value="_jump">指定${unit}数…</option>`:'';
    return `<select data-part="${key}" class="${active?'on':''}" aria-label="按${unit}筛选"><option value="">全部${unit}</option>${options}${jump}</select>`;
  }
  function typeRow(types){
    const cat=S.view,group=scope();
    if(group==='all')return '';
    const hasParent=['doc','ref','audio'].includes(cat);
    const all=hasParent?directorModel.types.filter(t=>t.cat===cat):directorModel.types.filter(t=>!['doc','inbox'].includes(t.cat));
    const primary=cat==='doc'?documents:hasParent?all.map(t=>t.id):media;
    const current=filters.type||(!hasParent&&cat!=='recent'?cat:'');
    const button=(id,label,n)=>`<button data-type="${esc(id)}" aria-pressed="${id===current}">${esc(label)}${n?`<span>${n}</span>`:''}</button>`;
    const rest=all.filter(t=>!primary.includes(t.id)&&(types[t.id]||t.id===current));
    const more=rest.length?`<select data-other-type aria-label="更多分类"><option value="">更多</option>${rest.map(t=>`<option value="${esc(t.id)}"${t.id===current?' selected':''}>${esc(t.label)} · ${types[t.id]||0}</option>`).join('')}</select>`:'';
    const parts=primary.map(id=>directorModel.get(id)).filter(Boolean).map(t=>button(t.id,t.label,types[t.id])).join('');
    const title=cat==='audio'?'全部声音':cat==='ref'?'全部参考':cat==='doc'?'全部文件':'全部素材';
    return `<div id="director-types" role="group" aria-label="细分分类">${button('',title)}${parts}${more}</div>`;
  }
  function draw(){
    const projects=$('#projs');
    projects.hidden=bar.hidden=isHome()||(!S.items.length&&!S.demo&&!S.set?.projs?.length);
    if(bar.hidden)return;
    const {types,projects:pc,episodes,segments}=snapshot();
    if(!projects.querySelector('.chipin'))projects.innerHTML=projectsRow(pc);
    const tabs=[['all','全部'],['doc','文件'],['media','素材']].map(([k,name])=>{
      const on=scope()===k;
      return `<button data-scope="${k}" class="${on?'on':''}" aria-pressed="${on}">${name}</button>`;
    }).join('');
    const versions=S.view==='doc'?'<select data-versions aria-label="版本范围"><option value="">全部版本</option><option value="active"'+(filters.versions==='active'?' selected':'')+'>隐藏历史</option><option value="old"'+(filters.versions==='old'?' selected':'')+'>仅历史版</option></select>':'';
    const parts=versions+partSelect('episode',episodes,'集')+partSelect('segment',segments,'段');
    const clear=filters.episode||filters.segment?`<button class="dir-clear" data-clear-parts title="清除集段筛选" aria-label="清除集段筛选">${icon('x',14)}</button>`:'';
    const markup=`<div id="director-main"><div class="seg" role="group" aria-label="内容范围">${tabs}</div>${parts}${clear}</div>${typeRow(types)}`;
    // Avoid knocking keyboard focus off the selectors as background work completes.
    if(bar._markup!==markup){bar.innerHTML=markup;bar._markup=markup}
  }
  function update(){
    S.char=null;clearSelection();render();enterGrid();
  }
  function chooseType(type){
    filters.fromBar=true;
    const t=directorModel.get(type);
    if(t){S.view=t.cat;filters.type=type;filters.media=false}
    else{
      filters.type='';
      if(!['doc','ref','audio'].includes(S.view)){S.view='recent';filters.media=true}
    }
    update();
  }
  bar.onclick=e=>{
    const b=e.target.closest('button');
    if(!b||mapleView.active)return;
    if(b.hasAttribute('data-scope')){
      const k=b.dataset.scope;
      S.view=k==='doc'?'doc':'recent';filters.media=k==='media';filters.type='';filters.fromBar=true;update();
    }else if(b.hasAttribute('data-type'))chooseType(b.dataset.type);
    else if(b.hasAttribute('data-clear-parts')){filters.episode=filters.segment='';update()}
  };
  bar.onchange=async e=>{
    if(mapleView.active)return;
    const el=e.target,key=el.dataset.part;
    if(el.hasAttribute('data-versions')){filters.versions=el.value;update();return}
    if(el.hasAttribute('data-other-type')){chooseType(el.value);return}
    if(!['episode','segment'].includes(key))return;
    let value=el.value;
    if(value==='_jump'){
      el.value=filters[key];
      const unit=key==='episode'?'集':'段';
      const input=await promptBox('指定'+unit+'数',{value:filters[key],placeholder:'输入数字',ok:'筛选',check:v=>{
        if(!/^\d+$/.test(v)||!hasPart(+v))return '请输入有效数字';
        const ok=S.items.some(it=>{
          if(!inProj(it))return false;
          const info=directorInfo(it);
          return (key==='episode'||includesPart(info,'episode',filters.episode))&&includesPart(info,key,v);
        });
        return ok?'':'当前范围没有这一'+unit;
      }});
      if(input==null)return;
      value=String(+input);
    }
    filters[key]=value;if(key==='episode')filters.segment='';
    update();bar.querySelector('[data-part="'+key+'"]')?.focus({preventScroll:true});
  };
  function expand(){
    filters.expanded=!filters.expanded;draw();
    $('#projs').scrollTop=0;$('#projs [data-projects]')?.focus({preventScroll:true});
  }
  function title(fallback){
    if(filters.type)return directorModel.get(filters.type)?.label||fallback;
    if(S.view==='recent'&&filters.media)return '素材';
    return fallback;
  }
  function badge(it){
    const info=directorInfo(it),type=infoLabel(it,info);
    const part=partLabel(info),project=projOf(it.proj)?.name;
    const text=[type,part||(S.proj==='all'?project:'')].filter(Boolean).join(' · ');
    const hint=[project,type,part,info.status].filter(Boolean).join(' · ');
    return `<span class="dot" title="${esc(hint)}"><i></i><span>${esc(text)}</span></span>`;
  }
  function options(items,selected){
    const n=items.length;
    return directorModel.types.map(t=>{
      const allowed=items.filter(i=>t.kinds.includes(i.kind)).length;
      if(!allowed)return '';
      return `<option value="${esc(t.id)}"${selected===t.id?' selected':''}>${esc(t.label)}${allowed<n?'（'+allowed+'/'+n+'）':''}</option>`;
    }).join('');
  }
  function bulk(){
    const items=[...S.sel].map(byId).filter(Boolean);
    return `<select data-b="director" aria-label="批量改分类"><option value="">改分类…</option>${options(items)}<option value="_auto">恢复自动分类</option></select>`;
  }
  function details(it){
    const info=directorInfo(it);
    const auto=info.manual?'恢复自动分类':'自动 · '+infoLabel(it,info);
    const via=[partLabel(info),info.status,info.manual?'手动指定':info.via].filter(Boolean).join(' · ');
    return `<label class="fl"><span>细分分类<span class="hint">${esc(via)}</span></span><select id="f-director" aria-label="细分分类"><option value="">${esc(auto)}</option>${options([it],info.manual?info.type:null)}</select></label>`;
  }
  function projectPicker(it,html){
    if(projs().length<=5)return html;
    const current=projOf(it.proj)?.name||'未分项目';
    return `<details class="dir-project-picker"><summary>项目 · ${esc(current)}<span class="hint">切换项目</span></summary>${html}</details>`;
  }
  function change(it,kind,val){
    let id=val==='_auto'?'':val;
    if(kind==='cat'){
      if(it.cat===val)return true;
      const candidates=directorModel.types.filter(t=>t.cat===val&&t.kinds.includes(it.kind));
      id=(candidates.find(t=>t.id===val)||candidates[0])?.id;
      if(!id)return false;
    }
    if(id&&!directorModel.get(id)?.kinds.includes(it.kind))return false;
    if(!directorSetType(it,id))return false;
    if(it.cat!=='inbox'&&!it.proj)it.proj='other';
    return true;
  }
  function preview(it,pv,text){
    pv.classList.add('dir-text');pv.removeAttribute('data-drag');
    pv.innerHTML='<pre tabindex="0"></pre><div class="dir-actions"><button class="btn sm" data-read>阅读全文</button><button class="btn sm" data-copy-text>复制全文</button></div>';
    pv.querySelector('pre').textContent=text.slice(0,6000)+(text.length>6000?'\n…':'');
    const copy=async()=>{
      try{await navigator.clipboard.writeText(text);toast('已复制全文')}
      catch{toast('剪贴板不可用，请选中文字后按 Ctrl+C','warn')}
    };
    pv.querySelector('[data-copy-text]').onclick=copy;
    const read=pv.querySelector('[data-read]');
    read.onclick=()=>{
      const m=$('#modal');if(!m.hidden)return;
      m.innerHTML='<div class="mc" id="director-reader" role="dialog" aria-modal="true" aria-labelledby="dir-read-title"><h3 id="dir-read-title"></h3><textarea readonly spellcheck="false" aria-label="文件正文"></textarea><div class="dir-actions"><button class="btn" data-copy-text>复制全文</button><button class="btn pri" data-m="no">关闭</button></div></div>';
      const body=m.querySelector('textarea');
      m.querySelector('h3').textContent=it.name;body.value=text;
      m.hidden=false;body.focus();body.setSelectionRange(0,0);
      m.onclick=e=>{
        if(e.target.closest('[data-copy-text]'))copy();
        if(e.target===m||e.target.closest('[data-m="no"]')){closeModal();if(read.isConnected)read.focus()}
      };
    };
  }
  return {snapshot,renderFrame,refreshItem,draw,reset,project,navigate,expand,title,badge,bulk,details,projectPicker,change,preview};
})();
