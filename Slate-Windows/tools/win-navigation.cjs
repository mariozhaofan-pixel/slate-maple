'use strict';

function neighboring(items,id,step){
  const at = items.findIndex(x=>x.id===id);
  return at<0 ? null : items[at+step] || null;
}

function installGridKeys(){
  function showNext(step,id,open){
    const list=visible(),item=neighboring(list,id,step);
    if(!item)return;
    const next=list.indexOf(item);
    if(next>=S.limit){S.limit=Math.ceil((next+1)/300)*300;renderGrid();}
    const card=document.querySelector('#grid .card[data-id="'+CSS.escape(item.id)+'"]');
    if(card){
      card.scrollIntoView({block:'nearest',inline:'nearest'});
      if(!open)card.focus({preventScroll:true});
    }
    if(open)cardClick(item.id,{});
  }
  document.addEventListener('keydown',e=>{
    if(e.isComposing||e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||
       !S.ready||!$('#modal').hidden||$('#cm')||isHome()||
       e.target.closest?.('input, textarea, select, [contenteditable=true], button, video, audio'))return;
    const card=e.target.closest?.('#grid .card');
    if(!S.open&&!card)return;
    const perRow=getComputedStyle($('#grid')).gridTemplateColumns.split(/\s+/).length;
    const step={ArrowLeft:-1,ArrowRight:1,ArrowUp:-perRow,ArrowDown:perRow}[e.key];
    if(!step||S.open&&(e.key==='ArrowUp'||e.key==='ArrowDown'))return;
    e.preventDefault();
    showNext(step,S.open||card.dataset.id,!!S.open);
  });
}

module.exports=function(html){
  const swap=(txt,target)=>{
    if(html.split(txt).length!==2)throw Error('Windows navigation anchor missing: '+txt.slice(0,46));
    html=html.replace(txt,()=>target);
  };
  const anchor="$('#grid').onkeydown=";
  swap(anchor,neighboring.toString()+'\n('+installGridKeys.toString()+')();\n'+anchor);
  return html;
};
module.exports.neighboring=neighboring;
