'use strict';
const fs=require('node:fs'), path=require('node:path');
module.exports = function linkSync(html) {
  if(html.includes('/* Slate linked sources v1 */'))return html;
  function once(from,to){
    if(html.split(from).length!==2)throw Error('Linked index anchor changed: '+from);
    html=html.replace(from,()=>to);
  }
  function omit(start,end,to=''){
    const i=html.indexOf(start),j=html.indexOf(end,i+start.length);
    if(i<0||j<0)throw Error('Missing linked index anchors '+start+' / '+end);
    html=html.slice(0,i)+to+html.slice(j);
  }
  once('const pathOf=it=>J(S.root,it.rel);','const pathOf=it=>it.sourcePath||J(S.root,it.rel);');
  once("watch:S.set.watch||''","watch:''");
  once('window.slate?.onBeforeClose(flushLibrary);','window.slate?.onBeforeClose(async()=>{await linksPending;await flushLibrary()});');
  omit('async function uniquePath(dir,name)','function newItem(path,orig,st)');
  omit('async function collect(p,out,depth,mediaOnly)','/* ---------- placement ---------- */',
    fs.readFileSync(path.join(__dirname,'link-runtime.js'),'utf8')+'\n');
  omit('async function walk(dir,rel,out,depth)','/* ---------- views ---------- */');
  once('const canSendItem = it => !!it && !it.localOnly;', 'const canSendItem = it => !!it && !it.localOnly && !it.missing && !it.linkRemoved;');
  once('function resumePendingItems(){','function resumePendingItems(previous){');
  once("if(it.st!=='new' && it.st!=='thinking')continue;", "if(!previous.has(it.id)||it.missing)continue;\n    if(it.linkedProbe && !it.localOnly){enqueue(it);continue}\n    if(it.st!=='new' && it.st!=='thinking')continue;");
  once("if(unreadable(it)){it.bad=true;", "if(unreadable(it)){delete it.linkedProbe;it.bad=true;");
  once("if(S.set.ai&&S.sample&&!S.aiOff){it.st='thinking';paintCard(it);",`if(!canSendItem(it))return;
 if(it.linkedProbe){
   const mode=it.linkedProbe;delete it.linkedProbe;
   if(mode==='index')ruleOnly(it);
   else if(it.st==='err'&&it.err==='unreadable'){delete it.err;it.st='rule'}
   return;
 }
 if(S.set.ai&&S.sample&&!S.aiOff){it.st='thinking';paintCard(it);`);
  once("it.lock=false;it.st='new';it.precise=", "delete it.linkedProbe;it.lock=false;it.st='new';it.precise=");
  once('const ids=new Set();\n      for(const it of idx.items){','const ids=new Set(), sourceKeys=new Set();\n      for(const it of idx.items){');
  once('ids.add(it.id);it.rel=slash(it.rel);',`if(it.sourcePath!=null){
          if(!absolute(it.sourcePath)||!absolute(it.sourceRoot)||!within(it.sourcePath,it.sourceRoot)||
            !/^[a-z]:\\//i.test(slash(it.sourcePath))||keyPath(baseOf(slash(it.sourcePath)))!==keyPath(it.name)||
            sourceKeys.has(keyPath(it.sourcePath)))throw Error('索引中有无效或重复的来源路径。');
          sourceKeys.add(keyPath(it.sourcePath));it.sourcePath=slash(it.sourcePath);it.sourceRoot=slash(it.sourceRoot);
        }
        ids.add(it.id);it.rel=slash(it.rel);`);
  omit('if(!absolute(S.set.watch)||!ptr?.watch', 'lastPermissions=JSON.stringify(permissions());',`sourceList=[];
        S.set.watch='';S.set.watchSince=0;
        await F.mkdir(J(meta(),'thumbs'),{recursive:true});
        if(!ptr||ptr.watch)await writeJSON(ptrPath(),permissions());
        `);
  once('if(!settings.refSeed||','if(settings.watch||settings.watchSince||!settings.refSeed||');
  omit('resumePendingItems();\n        rescan(false);','dragStart();',`const previous=new Set(S.items.map(it=>it.id));
        await rescan(false,{previous});
        setInterval(poll,8000);`);
  return html;
};
