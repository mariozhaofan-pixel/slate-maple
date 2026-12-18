'use strict';

// Keep imported local metadata intact. An explicit user reclassification can
// still process offline batches, while localOnly entries never enter AI jobs.
module.exports = function offlineGuard(html) {
  const marker = '/* Slate: offline catalog policy v1 */';
  if (html.includes(marker)) return html;
  function patch(from, to) {
    if (html.split(from).length !== 2) throw Error('Offline policy anchor changed: ' + from);
    html = html.replace(from, () => to);
  }

  patch('const REF_MAX=4,SURE=.85;', marker + `
const REF_MAX=4,SURE=.85;
const canSendItem = it => !!it && !it.localOnly;
const mayAutoIdentify = it => canSendItem(it) && !it.offlineBatch;
function selectedForAI(list){
  const allowed = list.filter(canSendItem);
  if(allowed.length !== list.length)toast('已跳过仅限本地的素材','warn');
  return allowed;
}
function resumePendingItems(){
  for(const it of S.items){
    if(it.st!=='new' && it.st!=='thinking')continue;
    if(!mayAutoIdentify(it)){
      it.st='rule';
      delete it.reid;
      continue;
    }
    it.st='new';
    enqueue(it);
  }
}`);
  patch("for(const it of S.items)if(it.st==='new'||it.st==='thinking'){it.st='new';enqueue(it);}", 'resumePendingItems();');
  patch('const list=pendingID().sort(', 'const list=pendingID().filter(mayAutoIdentify).sort(');
  patch('const pend = S.items.filter(i => i.cat', 'const pend = S.items.filter(i => mayAutoIdentify(i) && i.cat');
  patch('function pendingID(){return S.items.filter(i=>(', 'function pendingID(){return S.items.filter(i=>canSendItem(i)&&(');
  for(const fn of ['reclassify','reID']){
    const anchor='function '+fn+'(list){';
    patch(anchor,anchor+'list=selectedForAI(list);if(!list.length)return;');
  }
  for(const fn of ['function enqueue(it){', 'async function work(it){', 'function noteFix(it,before){', 'function makeRef(it,c){']){
    patch(fn,fn+'if(!canSendItem(it))return;');
  }
  patch('const refOK=(it,c)=>confirmed(it)', 'const refOK=(it,c)=>canSendItem(it)&&confirmed(it)');
  patch('const refsOf=c=>(c.refs||[]).filter(byId);', 'const refsOf=c=>(c.refs||[]).filter(id=>canSendItem(byId(id)));');
  patch('const anchorOf=S.set.chars.find(x=>(x.refs||[]).includes(it.id))','const anchorOf=canSendItem(it)&&S.set.chars.find(x=>(x.refs||[]).includes(it.id))');
  patch("canRef=one&&it.kind==='image'", "canRef=canSendItem(it)&&one&&it.kind==='image'");
  patch("if(b.dataset.d==='anchor'){const c=", "if(b.dataset.d==='anchor'&&canSendItem(it)){const c=");
  patch('const pool=[...S.items].sort(', 'const pool=S.items.filter(canSendItem).sort(');
  patch('const lines=pool.map((it,i)=>', "if(!pool.length){toast('没有可用于 AI 搜索的素材，请使用本地关键词搜索','warn');return}const lines=pool.map((it,i)=>");
  return html;
};
