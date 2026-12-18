'use strict';

// Project membership, character names and categories live in the index.
// Schema compatibility: dir remains a virtual key. Neither it nor any of
// these actions may change the original rel/sourcePath or the file itself.
module.exports = function virtualLibrary(html) {
  const marker = '/* Slate: virtual library v1 */';
  if (html.includes(marker)) return html;
  function section(start, end, content) {
    const i = html.indexOf(start);
    const j = html.indexOf(end, i + start.length);
    if (i < 0 || j < 0 || i !== html.lastIndexOf(start)) throw Error('Virtual library anchor changed: ' + start);
    html = html.slice(0,i) + content + '\n' + html.slice(j);
  }

  // Keep the source workflow's asynchronous completion hook for callers.
  section('function targetDir(it){', '/* ---------- thumbnails & probing', marker + `
async function place(){ /* Index only. The caller saves after editing. */ }
`);
  section('async function trayPrep(){', '/* ---------- modals', `
let exportingTray=false;
async function trayPrep(){
  if(S.demo||exportingTray||!S.tray.length)return;
  exportingTray=true;
  try{
    const tags=trayTags(),entries=S.tray.map((id,i)=>{
      const it=byId(id);
      if(!it||it.missing)throw Error('托盘里有原文件未连接，请先恢复访问或移出托盘。');
      return {path:pathOf(it),name:pad(i+1)+'_'+safe(tags[i].bare)+'_'+it.name};
    });
    const result=await window.slate.exportTray(entries);
    if(result?.count)toast('已导出 '+result.count+' 个编号副本，原文件不变。');
  }catch(e){toast('未完成导出：'+e.message,'err')}
  finally{exportingTray=false}
}
`);

  section('// 只收空的文件夹：', '// 名单文件（.json）', `
async function renameProj(p,name){
  const error=validName(name,S.set.projs,p);
  if(error){toast(error,'warn');return false}
  if(name===p.name)return true;
  p.name=name;p.dir=safe(name);saveSet();return true;
}
async function deleteProj(p){
  if(!S.demo&&busy()){toast('请等当前任务结束再删除项目','warn');return false}
  const list=S.items.filter(it=>it.proj===p.id);
  const ok=await confirmBox('删除项目「'+p.name+'」？',list.length
    ?'其中 '+list.length+' 个素材将归到「其他」。所有原文件和文件夹保持不变。'
    :'只删除项目名称，不影响原文件或文件夹。','删除项目',true);
  if(!ok)return false;
  S.set.projs=S.set.projs.filter(x=>x.id!==p.id);
  for(const c of S.set.chars)if(c.proj===p.id)c.proj='';
  if(S.proj===p.id)S.proj='all';
  for(const it of S.items)if(it.proj===p.id)it.proj='other';
  save();saveSet();return true;
}
function updateRoleNames(old,name){
  for(const it of S.items){
    const change=names=>[...new Set(names.map(n=>n===old?name:n).filter(Boolean))];
    if(it.chars.includes(old))it.chars=change(it.chars);
    if(it.sug?.includes(old)){
      it.sug=change(it.sug).filter(n=>!it.chars.includes(n));
      if(!it.sug.length)delete it.sug;
    }
  }
  if(S.char===old)S.char=name||null;
}
async function renameChar(c,name){
  const error=charErr(name,c);
  if(error){toast(error,'warn');return false}
  if(name===c.name)return true;
  if(!S.demo&&busy()){toast('请等当前任务结束再改名','warn');return false}
  updateRoleNames(c.name,name);c.name=name;save();saveSet();return true;
}
async function deleteChar(c){
  if(!S.demo&&busy()){toast('请等当前任务结束再删除角色','warn');return false}
  const n=S.items.filter(it=>it.chars.includes(c.name)).length;
  if(!await confirmBox('删除角色「'+c.name+'」？',n
    ?'将移除 '+n+' 个素材上的角色标记，保留素材和原文件。'
    :'只从角色名单中移除，不影响原文件。','删除角色',true))return false;
  S.set.chars=S.set.chars.filter(x=>x.id!==c.id);
  updateRoleNames(c.name,null);save();saveSet();return true;
}
`);
  section(" if(!S.demo)its.push({label:'在 资源管理器 中显示'", ' if(p!==OTHER)its.push(\'-\'', '');

  section('async function trashItems(list){', "$('#drawer').onclick=", `
async function trashItems(list){
  if(S.demo||!list.length)return;
  const ok=await confirmBox('从素材库移除 '+list.length+' 个素材？',
    '将移除这些条目及其标签和参考图关联。原文件会保留在原位置，不会进入回收站。','从素材库移除',true);
  if(!ok)return;
  try{
    const live=list.filter(it=>byId(it.id)===it);
    if(!live.length)return;
    await forgetLinked(live);
    detachLinkedItems(live);
    toast('已从素材库移除 '+live.length+' 个素材，原文件保持不变。');
  }catch(e){toast('未完成移除：'+e.message,'err')}
}
`);
  return html
    .replace('规则：这里的任何操作都不删文件。改名会连素材库里的文件夹一起改；删除只是把素材改归「其他」或「未分角色」，空掉的文件夹才收掉。', '项目和角色只改变索引记录。')
    .replaceAll('删除项目不会删文件，素材会移到「其他」','删除项目后，素材归到「其他」，原文件保持不变')
    .replaceAll('重新下载后再导入一次，或直接移到回收站。','请检查原文件，或从素材库移除此条目。')
    .replaceAll('移到回收站','从素材库移除')
    .replaceAll('按顺序复制到「_上傳順序」文件夹并打开','选择目标目录，按托盘顺序另存编号副本，保留原文件')
    .replaceAll('准备上传</button>', '导出编号副本</button>');
};
