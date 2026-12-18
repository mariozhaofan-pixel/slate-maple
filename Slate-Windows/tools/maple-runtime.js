/* Slate native MAPLE view. No extra library entries and no persisted file paths. */
const mapleView=(()=>{
 const api=(op,data={})=>window.slate.maple(op,data);
 const grid=$('#grid'),panel=$('#panel'),drawer=$('#drawer'),scroll=$('#scroll'),q=$('#q');
 const control=$('#projs'),bulk=$('#bulk'),empty=$('#emp');
 const names={Whoosh:'掠过',Riser:'上升',Hit:'打击',Boom:'低频轰击',Braam:'史诗号角',Reverse:'反向',Pulse:'脉冲',Drone:'持续底音',Stinger:'短促强调',BassDrop:'低频下坠',Downer:'下降',Ambience:'环境底声',Foley:'拟音',Cymbal:'镲片',Texture:'质感层'};
 const fmt=n=>Number(n||0).toLocaleString('zh-CN'),sec=n=>Number(n||0).toFixed(2)+'s';
 const text=(a=[])=>a.join(' · ');
 const btn=(action,label,cls='chip',attrs='')=>`<button class="${cls}" data-mp="${action}" ${attrs}>${label}</button>`;
 const selected=new Map(),prepared=new Map(),waiting=new Map(),tracks=new Map();
 let busyView=false,scope='all',layout='grid',back=null,stats=null,rows=[],page=0,count=0;
 let group='',role='',review='any',voice='any',duration='',similar='',term='',last='',current='';
 let run=0,session=0,playNo=0,mixNo=0,timer,hover,rendered=[],playing='',activeMix=false;
 const limit=60;
 function nav(){
  if(!window.slate?.maple)return;
  const ref=$('#navlist [data-v="audio"]')||$('#navlist .ni:last-child');
  if(ref)ref.insertAdjacentHTML('afterend',`<button class="ni" id="mp-nav" style="--c:${CAT.audio.c}" title="MAPLE 声音库"><span class="ic">${icon('wave',17)}</span><span class="lb">MAPLE 声音库</span></button>`);
 }
 function stop(){
  playNo++;playing='';
  const audio=$('#mp-audio');if(audio){audio.pause();audio.removeAttribute('src');audio.load()}
 }
 function hide(){
  stop();current='';mixNo++;activeMix=false;rendered=[];
  drawer.classList.remove('open');drawer.replaceChildren();refresh();
 }
 function leave(restore=true){
  if(!busyView)return;
  clearTimeout(timer);clearTimeout(hover);run++;session++;hide();busyView=false;grid.removeAttribute('aria-busy');
  prepared.clear();waiting.clear();selected.clear();tracks.clear();rows=[];last='';
  q.value=back.q;q.placeholder=back.ph;$('.search').dataset.aiSwitch='';
  grid.classList.remove('mp-list');panel.classList.remove('mp');
  bulk.replaceChildren();control.replaceChildren();empty.replaceChildren();grid.replaceChildren();
  S.open=null;render();
  if(restore){
   if(back.open&&byId(back.open))renderDrawer(byId(back.open));
   scroll.scrollTop=back.scroll;back.focus?.focus?.({preventScroll:true});
  }
 }
 function error(err){
  const s=err?.message||String(err);
  if(busyView)toast(s,'warn')
 }
 function issue(err){
  grid.replaceChildren();rows=[];
  empty.innerHTML=`<div class="empty"><h2>声音库暂不可用</h2><p>${esc(err?.message||err)}</p>${btn('retry','重试','btn')}</div>`
 }
 async function enter(){
  if(busyView){leave();return}
  if(!S.ready||$('.search').classList.contains('ai'))return toast('请等待素材库准备完成','warn');
  clearTimeout(qT);closeMenu();stopHover();io.disconnect();
  back={open:S.open,q:q.value,ph:q.placeholder,scroll:scroll.scrollTop,focus:document.activeElement};
  $('#drawer').querySelectorAll('audio,video').forEach(a=>a.pause());
  renderDrawer(null);drawer.replaceChildren();busyView=true;stats=null;const id=++session;
  panel.classList.remove('home');panel.classList.add('mp');$('#pop').hidden=true;
  document.documentElement.classList.remove('aur','mono');
  document.documentElement.style.setProperty('--acc',CAT.audio.c);
  $('#navlist .ni.on')?.classList.remove('on');$('#mp-nav').classList.add('on');
  $('#tic').innerHTML=icon('wave',22);$('#tt').textContent='MAPLE';
  $('#ts').innerHTML=btn('back','返回素材库','')+'<span id="mp-count">读取本地索引…</span>';
  $('#qk').textContent='Enter';q.placeholder='搜索场景、声音或台词';q.value=term;
  control.hidden=false;control.replaceChildren();bulk.hidden=true;
  grid.classList.remove('enter');grid.replaceChildren();empty.replaceChildren();scroll.scrollTop=0;
  try{
   const data=await api('status');if(!busyView||id!==session)return;
   stats=data;controls();search()
  }catch(e){if(busyView&&id===session)issue(e)}
 }
 function dropdown(key,value,values){
  return `<select data-filter="${key}" aria-label="${esc(values[0][1])}">${values.map(([k,n])=>`<option value="${esc(k)}"${k===value?' selected':''}>${esc(n)}</option>`).join('')}</select>`
 }
 function controls(){
  grid.classList.toggle('mp-list',layout==='list');
  for(const b of document.querySelectorAll('[data-layout]'))b.classList.toggle('on',b.dataset.layout===layout);
  const tabs=[['all','全部'],['premium','高级感音效'],['combos','组合试听']];
  control.innerHTML=tabs.map(([k,t])=>btn('tab',t,'pj'+(scope===k?' on':''),`data-tab="${k}"`)).join('');
  if(scope==='combos')return;
  control.insertAdjacentHTML('beforeend',
   dropdown('group',group,[['','全部分类'],...(stats.groups||[]).map(g=>[g.name,g.name])])+
   dropdown('role',role,[['','全部声部'],...(stats.roles||Object.keys(names)).map(k=>[k,(names[k]||'')+' '+k])])+
   dropdown('review',review,[['any','核听状态'],['verified','全条核听'],['pending','待核全条']])+
   dropdown('voice',voice,[['any','不限语音'],['yes','含语音'],['no','无词候选']])+
   dropdown('duration',duration,[['','全部时长'],['1','1 秒内'],['3','3 秒内'],['10','10 秒内'],['30','30 秒内']])+
   (term||group||role||review!=='any'||voice!=='any'||duration||similar?btn('reset',similar?'退出相似':'重置','pj'):''))
 }
 function reset(){
  term=group=role=duration=similar=q.value='';voice=review='any'
 }
 async function search(n=0){
  if(!busyView||!stats)return;
  clearTimeout(timer);const stamp=++run;
  hide();last='';page=n;rows=[];grid.replaceChildren();empty.replaceChildren();
  $('#mp-count').textContent='搜索中…';grid.setAttribute('aria-busy','true');
  try{
   let result;
   if(scope==='combos'){
    const needle=term.toLowerCase().split(/\s+/);
    const found=stats.combos.filter(x=>needle.every(k=>[x.name,x.use,x.formula,...x.layers.map(t=>names[t.role])].join(' ').toLowerCase().includes(k)));
    result={items:found.map(x=>({...x,combo:true})),total:found.length}
   }else result=await api('search',{q:term,group,role,premium:scope==='premium',review,voice,maximum:duration?Number(duration):null,similar,offset:n*limit,limit});
   if(stamp!==run||!busyView)return;
   rows=result.items;count=result.total;
   $('#mp-count').textContent=fmt(count)+(scope==='combos'?' 组':' 条');
   controls();cards();scroll.scrollTop=0;
  }catch(e){if(stamp===run&&busyView){$('#mp-count').textContent='未连接';issue(e)}}
  finally{if(stamp===run)grid.removeAttribute('aria-busy')}
 }
 function wave(x){
  const peaks=x.peaks||[];
  if(!peaks.length)return `<span class="mp-text">${esc(x.formula||x.label)}</span>`;
  return `<svg class="mp-wave" viewBox="0 0 ${peaks.length*3} 48" preserveAspectRatio="none" aria-hidden="true">${peaks.map((p,i)=>{const h=Math.max(1,Math.min(46,Number(p)*46));return `<rect x="${i*3}" y="${24-h/2}" width="2" height="${h}" fill="currentColor"/>`}).join('')}</svg>`
 }
 function status(x){return x.reviewed?'全条核听':x.audit?.heard?'局部核听':'自动 · '+(x.confidence||'待定')}
 function cards(){
  grid.innerHTML=rows.map((x,i)=>`<div class="card mp-drag" data-id="mp-${esc(x.id)}" data-row="${i}" data-kind="audio" data-mpd="row" draggable="true" tabindex="0" title="${esc(x.name)} · 拖到剪辑软件">
    <div class="mp-name">${esc(x.combo?x.id+'  '+x.name:x.name)}</div>
    ${x.combo?'':btn('mark',icon('plus',15),'add','title="加入多选  Ctrl 或 Shift"')}
    <div class="mp-preview">${btn('play',icon('play',14),'','title="试听  空格"')}${wave(x)}</div>
    <div class="mp-text">${esc(x.combo?x.use:text([x.label,...(x.uses||[]).slice(0,2)]))}</div>
    <div class="k"><span class="tag">${esc(x.combo?x.layers.length+' 层':x.roles?.[0]||x.group)}</span><span class="tag${x.reviewed?' mp-ok':''}">${esc(x.combo?'合成 WAV':status(x))}</span><span class="tag t">${sec(x.duration)}</span></div>
   </div>`).join('');
  empty.innerHTML=!rows.length?`<div class="empty"><h2>没有匹配声音</h2><p>换个说法或减少筛选条件</p>${btn('reset','清除筛选','btn')}</div>`:
   count>limit?`<div class="mp-page">${btn('prev','上一页','btn',page?'':'disabled')}${page+1} / ${Math.ceil(count/limit)}${btn('next','下一页','btn',(page+1)*limit>=count?'disabled':'')}</div>`:'';
  refresh()
 }
 function drag(label,kind){return btn('reveal',icon('grip',14)+label,'btn mp-drag',`draggable="true" data-mpd="${kind}" title="拖到剪辑软件，点击在资源管理器中显示"`)}
 function refresh(){
  for(const card of grid.querySelectorAll('[data-row]')){
   const x=rows[+card.dataset.row];if(!x)continue;
   card.classList.toggle('mp-selected',x.id===current);
   const on=selected.has(x.id);
   card.classList.toggle('sel',on);
   const add=card.querySelector('.add');
   if(add){add.classList.toggle('in',on);add.innerHTML=on?String([...selected.keys()].indexOf(x.id)+1):icon('plus',15)}
  }
  const n=selected.size;bulk.hidden=!n;
  bulk.innerHTML=n?`<b>已选 ${n} 条</b>${drag('拖出所选','many')}${btn('mix','叠层混音','',n<2||n>8?'disabled title="选择 2–8 条"':'')}${btn('clear','清空','x')}`:'';
 }

 function prepare(data){
  const k=JSON.stringify(data),epoch=session;
  if(prepared.has(k))return Promise.resolve(prepared.get(k));
  if(waiting.has(k))return waiting.get(k);
  const pending=api('prepare',data).then(r=>{
   if(!r?.files?.length)throw Error('未找到可用音频');
   if(busyView&&epoch===session){
    if(prepared.size>120)prepared.delete(prepared.keys().next().value);
    prepared.set(k,r.files)
   }
   return r.files
  }).finally(()=>{if(waiting.get(k)===pending)waiting.delete(k)});
  waiting.set(k,pending);return pending
 }
 const req=(x,mode='full',slot)=>x.combo?{combo:x.id,mode,...(slot?{slot}:{})}:{ids:[x.id]};
 const active=()=>rows.find(x=>x.id===current);
 function source(el){
  const kind=el.dataset.mpd;
  if(kind==='render')return rendered.slice(0,1);
  if(kind==='tracks')return rendered.slice(1);
  if(kind==='many')return {ids:[...selected.keys()]};
  const x=kind==='row'?rows[+el.dataset.row]:active();
  if(!x)return [];
  if(kind==='row'&&selected.has(x.id)&&selected.size>1)return {ids:[...selected.keys()]};
  if(kind==='stems')return req(x,'stems');
  if(kind.startsWith('solo-'))return req(x,'solo',Number(kind.slice(5)));
  return req(x)
 }
 function warm(el){
  const data=source(el);
  if(!Array.isArray(data))prepare(data).catch(()=>{})
 }
 async function reveal(el){
  const data=source(el),epoch=session;
  const files=Array.isArray(data)?data:await prepare(data);
  if(files.length&&busyView&&epoch===session)await api('reveal',{token:files[0].token})
 }
 window.addEventListener('dragstart',e=>{
  if(!busyView)return;
  const el=e.target.closest('[data-mpd]');if(!el)return;
  e.preventDefault();e.stopImmediatePropagation();
  const data=source(el),files=Array.isArray(data)?data:prepared.get(JSON.stringify(data));
  if(!files?.length){warm(el);return toast('声音正在准备，请稍后再拖','warn')}
  if(DRAG.ds)return;
  DRAG.ds=true;
  api('drag',{tokens:files.map(f=>f.token)}).catch(e=>{prepared.clear();error(e)}).finally(()=>{DRAG.ds=false;dropOff()})
 },true);
 panel.addEventListener('pointerdown',e=>{if(busyView){const el=e.target.closest('[data-mpd]');if(el)warm(el)}},true);
 panel.addEventListener('pointerover',e=>{
  if(!busyView)return;
  const el=e.target.closest('[data-mpd]');if(!el||el.contains(e.relatedTarget))return;
  clearTimeout(hover);hover=setTimeout(()=>{if(busyView&&el.matches(':hover'))warm(el)},110)
 });
 function mark(x,range){
  const i=rows.findIndex(t=>t.id===last),j=rows.indexOf(x);
  if(range&&i>=0){
   const group=rows.slice(Math.min(i,j),Math.max(i,j)+1);
   if(new Set([...selected.keys(),...group.map(t=>t.id)]).size>64)return toast('每次最多选择 64 条','warn');
   group.forEach(t=>selected.set(t.id,t))
  }else if(selected.has(x.id))selected.delete(x.id);
  else if(selected.size<64)selected.set(x.id,x);
  else return toast('每次最多选择 64 条','warn');
  last=x.id;
  if(activeMix)hide();refresh();
  if(selected.size)warm(bulk.querySelector('[data-mpd]'))
 }
 function header(title){
  drawer.style.setProperty('--c',CAT.audio.c);
  drawer.innerHTML=`<div class="dh"><span class="pill"><i></i>${esc(title)}</span>${btn('close',icon('x',18),'ib','title="关闭 Esc"')}</div><div class="db"></div>`;
  drawer.classList.add('open');return drawer.querySelector('.db')
 }
 const player=()=>'<audio id="mp-audio" class="mp-player" controls controlslist="nodownload" preload="metadata"></audio><div id="mp-note" class="mp-soft" hidden></div>';
 function note(msg){
  const n=$('#mp-note');if(n){n.hidden=!msg;n.textContent=msg}
 }
 async function play(data,at=0,autoplay=true,reset=false){
  const a=$('#mp-audio');if(!a)return;
  const k=Array.isArray(data)?data[0]?.token:JSON.stringify(data);
  if(k===playing&&a.hasAttribute('src')&&!reset){
   if(!a.paused){a.pause();return}
   return a.play().catch(error)
  }
  const id=++playNo;
  a.pause();playing=k;note('准备试听…');
  try{
   const files=Array.isArray(data)?data:await prepare(data);
   if(id!==playNo||!busyView||!a.isConnected)return;
   a.onerror=()=>{if(id===playNo&&a.error){playing='';prepared.delete(k);note('音频无法播放，请检查原件')}};
   a.onloadedmetadata=()=>{if(id===playNo){a.currentTime=Math.max(0,Math.min(at,a.duration-.001));note('')}};
   a.src=files[0].url;
   if(autoplay)await a.play()
  }catch(e){if(id===playNo){playing='';note('试听失败 · '+e.message)}}
 }
 function inspect(x,autoplay=true,at=0){
  if(!activeMix&&current===x.id&&drawer.classList.contains('open')){
   if(x.combo)drawer.querySelectorAll('[data-ver]').forEach(b=>b.classList.toggle('on',b.dataset.ver==='full'));
   if(autoplay)play(req(x),at,true,at>0);return
  }
  stop();activeMix=false;mixNo++;rendered=[];current=last=x.id;
  const box=header(x.combo?'组合试听':x.group+' · '+x.label);
  box.innerHTML=`<div class="fn">${esc(x.name)}</div>${!x.combo?wave(x):''}${player()}
   <div class="acts">${drag(x.combo?'拖出合成':'拖出原音','one')}${x.combo?drag('拖出分轨','stems'):btn('like','以声找声','btn')}</div>
   <div class="mp-text">${esc(x.combo?x.use:text(x.uses)||x.caption)}</div>`;
  if(x.combo){
   box.insertAdjacentHTML('beforeend',btn('full','完整组合','chip on','data-ver="full"')+
    x.layers.map(l=>`<div class="mp-track"><div class="mp-row"><b>${esc(names[l.role]||l.role)}</b><small>落点 ${sec(l.at??x.anchor+l.delta)}</small></div><div class="mp-text">${esc(l.name)}</div>
    <div class="chips">${btn('solo','单听此层','chip',`data-slot="${+l.slot}" data-ver="solo"`)}${btn('omit','去掉此层','chip',`data-slot="${+l.slot}" data-ver="omit"`)}${drag('拖出','solo-'+Number(l.slot))}</div></div>`).join(''));
   prepare(req(x,'stems')).catch(()=>{})
  }else{
   const jump=(s,t)=>Number.isFinite(t)?btn('jump',esc(s)+'  '+sec(t),'chip',`data-at="${t}"`):'';
   box.insertAdjacentHTML('beforeend',`<div class="chips">${jump('起音',x.onset)}${jump('峰值',x.peak_s)}${(x.roles||[]).map(k=>jump(names[k]||k,x.sync?.[k])).join('')}</div>
    ${x.transcript?`<div class="fl">台词<div class="mp-text">${esc(x.transcript)}</div></div>`:''}
    <div class="chips">${(x.segments||[]).map(s=>jump(s.alias||s.text,s.start)).join('')}</div>
    <dl class="info"><dt>分类</dt><dd>${esc(status(x))}</dd><dt>时长</dt><dd>${sec(x.duration)}</dd><dt>原音</dt><dd>${esc(x.codec)} · ${Number(x.rate)/1000} kHz · ${+x.channels} 声道</dd></dl>
    <div class="mp-text">${esc(x.review_note||x.audit?.heard||x.caption)}</div><div class="mp-soft">${esc(text(x.flags))}</div>`)
  }
  refresh();play(req(x),at,autoplay,true)
 }
 function mix(){
  if(selected.size<2||selected.size>8)return;
  stop();current='';activeMix=true;mixNo++;rendered=[];
  const box=header('叠层混音 · '+selected.size+' 轨');
  const layers=[...selected.values()];
  for(const x of layers)if(!tracks.has(x.id))tracks.set(x.id,{id:x.id,gain:0,offset:0});
  box.innerHTML=`<div class="mp-soft">从每条开头取至多 30 秒，延迟从时间线零点算起。</div>${layers.map((x,i)=>{
   const t=tracks.get(x.id);
   return `<div class="mp-track" data-track="${i}"><div class="mp-row"><div class="fn">${esc(x.name)}</div>${btn('remove',icon('x',14),'ib','title="移出混音"')}</div>
   <div class="mp-row"><small>增益</small><input type="range" min="-60" max="12" step="0.5" value="${t.gain}" aria-label="增益"><small class="mp-db">${t.gain} dB</small></div>
   <div class="mp-row"><small>延迟（秒）</small><input type="number" min="0" max="60" step="0.01" value="${t.offset}" aria-label="延迟秒数"></div></div>`
  }).join('')}${btn('render','合成并试听','btn pri')}<div id="mp-result"></div>`;
  box.querySelectorAll('input').forEach(input=>input.oninput=()=>{
   const tr=input.closest('[data-track]'),t=tracks.get(layers[+tr.dataset.track].id);
   if(input.type==='range'){t.gain=+input.value;tr.querySelector('.mp-db').textContent=t.gain+' dB'}
   else t.offset=input.valueAsNumber;
   mixNo++;stop();rendered=[];$('#mp-result').replaceChildren();box.querySelector('[data-mp=render]').disabled=false
  });
  refresh()
 }
 async function renderMix(button){
  const layers=[...selected.keys()].map(id=>({...tracks.get(id)}));
  if(layers.some(t=>!Number.isFinite(t.offset)||t.offset<0||t.offset>60))return toast('延迟请填 0 到 60 秒','warn');
  const n=++mixNo;button.disabled=true;stop();rendered=[];
  const target=$('#mp-result');target.textContent='合成中…';
  try{
   const out=await api('render',{layers});if(n!==mixNo||!activeMix)return;
   rendered=out.files;
   target.innerHTML=player()+`<div class="acts">${drag('拖出合成','render')}${drag('拖出分轨','tracks')}</div><div class="mp-soft">${sec(out.duration)} · 48 kHz / 24 bit WAV${out.trim_db?' · 防削波 '+Number(out.trim_db).toFixed(1)+' dB':''}</div>`;
   target.scrollIntoView({block:'nearest'});play(rendered)
  }catch(e){if(n===mixNo)target.textContent=e.message}
  finally{button.disabled=false}
 }

 function findNow(){
  term=q.value.trim();similar='';$('.search').classList.toggle('has',!!term);
  clearTimeout(timer);search()
 }
 $('#navlist').addEventListener('click',e=>{
  if(e.target.closest('#mp-nav')){e.stopImmediatePropagation();enter()}
  else if(busyView&&e.target.closest('[data-v]'))leave(false)
 },true);
 $('#setb').addEventListener('click',()=>{if(busyView)leave()},true);
 q.addEventListener('input',e=>{
  if(!busyView)return;e.stopImmediatePropagation();clearTimeout(timer);term=q.value.trim();
  if(!e.isComposing)timer=setTimeout(findNow,220)
 },true);
 q.addEventListener('compositionend',()=>{if(busyView){clearTimeout(timer);timer=setTimeout(findNow,220)}});
 control.addEventListener('change',e=>{
  if(!busyView)return;
  const {value,dataset:{filter}}=e.target;
  if(filter==='role')role=value;
  if(filter==='group')group=value;
  if(filter==='review')review=value;
  if(filter==='voice')voice=value;
  if(filter==='duration')duration=value;
  search()
 },true);
 panel.addEventListener('contextmenu',e=>{
  if(busyView&&e.target.closest('#grid,#drawer,#projs')){e.stopImmediatePropagation();e.preventDefault()}
 },true);
 panel.addEventListener('click',e=>{
  if(!busyView)return;
  const b=e.target.closest('[data-mp]'),action=b?.dataset.mp;
  const card=e.target.closest('[data-row]'),x=active();
  if(!e.target.closest('#grid,#projs,#bulk,#drawer,#emp,#ts,#mp-layout'))return;
  e.stopImmediatePropagation();
  if(card){
   const item=rows[+card.dataset.row];
   if(!item.combo&&(action==='mark'||e.shiftKey||e.ctrlKey||e.metaKey))mark(item,e.shiftKey);
   else inspect(item,true);
   return
  }
  const layoutButton=e.target.closest('[data-layout]');
  if(layoutButton){layout=layoutButton.dataset.layout;controls();return}
  if(e.target.closest('#drawer .mp-wave')&&x){
   const bounds=e.target.closest('.mp-wave').getBoundingClientRect();
   play(req(x),Math.max(0,(e.clientX-bounds.left)/bounds.width*x.duration),true,true);return
  }
  switch(action){
   case 'back':leave();break;
   case 'retry':if(stats)search();else{leave();enter()}break;
   case 'reset':reset();search();break;
   case 'tab':scope=b.dataset.tab;reset();search();break;
   case 'prev':search(page-1);break;
   case 'next':search(page+1);break;
   case 'close':hide();break;
   case 'clear':selected.clear();if(activeMix)hide();refresh();break;
   case 'reveal':reveal(b).catch(error);break;
   case 'like':reset();scope='all';similar=x.id;search();break;
   case 'jump':play(req(x),Math.max(0,+b.dataset.at-.09),true,true);break;
   case 'full':case 'solo':case 'omit':
    drawer.querySelectorAll('[data-ver]').forEach(n=>n.classList.toggle('on',n===b));
    play(req(x,action,+b.dataset.slot));break;
   case 'remove':selected.delete([...selected.keys()][+b.closest('[data-track]').dataset.track]);if(selected.size<2)hide();else mix();break;
   case 'mix':mix();break;
   case 'render':renderMix(b);break;
  }
 },true);
 window.addEventListener('keydown',e=>{
  if(!busyView||!$('#modal').hidden)return;
  if(e.target===q){
   e.stopImmediatePropagation();
   if(e.isComposing||e.keyCode===229)return;
   if(e.key==='Enter'){e.preventDefault();findNow()}
   if(e.key==='Escape'){q.value='';findNow();q.blur()}
   return
  }
  if(e.isComposing||e.keyCode===229)return;
  if(e.key==='Escape'){
   e.preventDefault();e.stopImmediatePropagation();
   if(drawer.classList.contains('open'))hide();
   else if(selected.size){selected.clear();refresh()}
   else leave();return
  }
  if(e.target.closest?.('input,textarea,select,audio,[contenteditable]')){e.stopImmediatePropagation();return}
  const ctrl=e.ctrlKey||e.metaKey,key=e.key.toLowerCase(),card=e.target.closest?.('[data-row]');
  const index=card?+card.dataset.row:rows.findIndex(x=>x.id===current);
  const step={arrowleft:-1,arrowright:1,arrowup:-1,arrowdown:1}[key];
  if(ctrl&&key==='f'){q.focus();q.select()}
  else if(ctrl&&key==='a'&&scope!=='combos'){
   if(activeMix)hide();selected.clear();for(const x of rows)selected.set(x.id,x);
   refresh();const many=bulk.querySelector('[data-mpd]');if(many)warm(many)
  }
  else if(ctrl&&key==='c'&&!String(getSelection()).trim()){toast('按住卡片或「拖出」即可直接拖到剪辑软件')}
  else if(ctrl||e.altKey){if(ctrl&&[',','o'].includes(key))leave();return}
  else if(key===' '&&!e.repeat){
   if(card&&rows[index].id!==current)inspect(rows[index]);
   else{const a=$('#mp-audio');if(a?.src){if(a.paused)a.play().catch(error);else a.pause()}else if(rows[0]&&!activeMix)inspect(rows[0])}
  }
  else if(key==='enter'&&card)inspect(rows[index]);
  else if(step&&rows.length&&!activeMix){
   const stride=layout==='grid'&&['arrowup','arrowdown'].includes(key)?getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length:1;
   const i=index<0?0:index+stride*step;
   if(rows[i]){
    const next=grid.children[i];next.focus({preventScroll:true});next.scrollIntoView({block:'nearest'});
    if(e.shiftKey&&!rows[i].combo)mark(rows[i],true);
    else if(current)inspect(rows[i],!$('#mp-audio')?.paused)
   }
  }else return;
  e.preventDefault();e.stopImmediatePropagation()
 },true);
 return {nav,get active(){return busyView}};
})();
