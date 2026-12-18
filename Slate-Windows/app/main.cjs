'use strict';
const {app,BrowserWindow,Menu,dialog,ipcMain,protocol,safeStorage,session,nativeImage,shell} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const {createFiles} = require('./files.cjs');
const {createSources} = require('./sources.cjs');
const {createCleanup} = require('./cleanup.cjs');
const {exportTray,previousWatch} = require('./linked-io.cjs');
const {createAI} = require('./ai.cjs');
const {runMedia} = require('./media.cjs');
const {openVideo} = require('./video-frames.cjs');
const {serve,page} = require('./protocol.cjs');
const {createMaple} = require('./maple-ipc.cjs');
const posix = s => s.replaceAll('\\','/');
const testHome = !app.isPackaged && process.env.SLATE_TEST_HOME ? path.resolve(process.env.SLATE_TEST_HOME):'';
if(testHome && (path.dirname(testHome).toLowerCase()!==path.resolve(os.tmpdir()).toLowerCase() || !/^SlateTest-[^\\/]+$/i.test(path.basename(testHome)))) throw Error('Choose a separate SlateTest-* directory in TEMP');
app.setName('Slate 导演素材库');
app.setAppUserModelId('Slate.Director.Windows');
const data = testHome ? path.join(testHome,'UserData') : path.join(app.getPath('appData'),'SlateDirector');
fs.mkdirSync(data,{recursive:true});
app.setPath('userData',data);
app.setPath('sessionData',data);
const resources = app.isPackaged ? process.resourcesPath:path.join(__dirname,'..','build');
const icon = path.join(__dirname,'..','assets','Slate.ico');
const home = posix(testHome||app.getPath('home'));
const defaultLibrary = posix(path.join(testHome?path.join(home,'Videos'):app.getPath('videos'),'导演素材库'));
const tasks = new Map();
let win, files, sources, cleanup, ai, maple, pendingClose, closing=false;
protocol.registerSchemesAsPrivileged(['slate-app','slate-media'].map(scheme=>({scheme,privileges:{
  standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:scheme==='slate-media',codeCache:false
}})));
function error(code='EACCES',description='操作未获授权'){throw Object.assign(Error(code+': '+description),{code});}
function trusted(e){
  return win && !win.isDestroyed() && e.sender===win.webContents &&
    e.senderFrame===win.webContents.mainFrame && e.senderFrame.url===page;
}
function copyFiles(paths){
  if(!paths.length || paths.length>200)error('EINVAL','请选择 1 到 200 个文件');
  const list=paths.map(p=>path.normalize(files.check(p)));
  return new Promise((resolve,reject)=>{
    const child=cp.execFile(path.join(resources,'SlateClipboard.exe'),[],{windowsHide:true,timeout:9500},err=>{
      if(err)reject(new Error('复制未完成，请重试'));
      else resolve({code:0,out:'ok',err:''});
    });
    child.stdin.on('error',reject);
    child.stdin.end(list.join('\n')+'\n','utf8');
  });
}
async function run(id,cmd,args){
  if(typeof id!=='string'||tasks.has(id)||!Array.isArray(args)||!args.every(x=>typeof x==='string'))error('EINVAL','参数有误');
  if(cmd==='/usr/bin/osascript' && args[2]==='-e' && args.length>4) return copyFiles(args.slice(4));
  if(!['/usr/bin/qlmanage','/usr/bin/sips','/usr/bin/avmediainfo','/usr/bin/afinfo','/usr/bin/mdls'].includes(cmd))error();
  args[args.length-1]=files.check(args.at(-1));
  if(cmd==='/usr/bin/qlmanage'){
    args[4]=files.check(args[4],true);
    if(!/\/\.director\/tmp\/[^/]+$/i.test(args[4])) error();
    files.check(args[4]+'/'+path.basename(args.at(-1))+'.png',true);
  }
  const controller=new AbortController();
  tasks.set(id,controller);
  const timer=setTimeout(()=>controller.abort(),20000);
  try {
    return await runMedia(cmd,args,{nativeImage,signal:controller.signal,
       ffmpeg:path.join(resources,'media','ffmpeg.exe'),ffprobe:path.join(resources,'media','ffprobe.exe')});
  } finally { clearTimeout(timer);tasks.delete(id); }
}
function popup(items){
  return new Promise(resolve=>{
    const menu=Menu.buildFromTemplate(items.slice(0,250).map((item,i)=>item.type==='separator'?{type:'separator'}:
      {label:String(item.label).replaceAll('&','&&'),enabled:item.enabled!==false,click:()=>resolve(i)}));
    menu.popup({window:win,callback:()=>setImmediate(()=>resolve(-1))});
  });
}
let videoBusy=false;
async function authorizeVideo(raw,root){
  // An index entry cannot grant access. Conversely a temporary drop grant
  // or a folder still open in the library picker is not a catalog source.
  const file=files.check(raw);
  const key=p=>posix(p).toLowerCase();
  const target=key(file);
  const index=files.check(root+'/.director/index.json');
  const stat=fs.lstatSync(index);
  if(!stat.isFile()||stat.size>128*1024*1024)error();
  const {items}=JSON.parse((await fs.promises.readFile(index,'utf8')).replace(/^\uFEFF/,''));
  const linked=!target.startsWith(key(root)+'/');
  if(!linked && target.startsWith(key(root)+'/.director/'))error();
  if(!Array.isArray(items)||!items.some(it=>it?.kind==='video'&&!it.localOnly&&!it.missing&&!it.linkRemoved &&
    (linked ? typeof it.sourcePath==='string' && key(it.sourcePath)===target :
      it.sourcePath==null && typeof it.rel==='string' && key(root+'/'+it.rel)===target)))error();
  if(linked && !(await sources.list()).some(s=>{
    const base=key(s.path);
    return s.online && (s.kind==='file' ? target===base :
      target.startsWith(base+'/') && (!s.legacy || key(path.dirname(file))===base));
  }))error();
  if(closing||files.library()!==root||!fs.lstatSync(files.check(file)).isFile())error();
  return file;
}
async function analyzeVideo(args){
  const [raw,prompt]=args;
  if(videoBusy||closing)error('video_busy');
  if(args.length!==2||typeof raw!=='string'||raw.length>32767||!/^[a-z]:[\\/]/i.test(raw)||
     !/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(raw)||typeof prompt!=='string'||
     !prompt.trim()||Buffer.byteLength(prompt)>262144)error('bad_input');
  videoBusy=true;
  try{
    const root=files.library();
    const check=()=>authorizeVideo(raw,root).catch(()=>error());
    const file=await check();
    const source=await openVideo(file,{ffmpeg:path.join(resources,'media','ffmpeg.exe'),
      ffprobe:path.join(resources,'media','ffprobe.exe')});
    await check(); // The user may have removed the source during probing.
    source.authorize=async()=>{await check();};
    const read=source.read;
    source.read=async call=>{
      await check();
      const frames=await read(call);
      await check();
      return frames;
    };
    const result=await ai.video(prompt,source);
    await check();
    return result;
  }catch(e){
    if(/^VIDEO_(INVALID|DECODE|LIMIT|CHANGED)$/.test(e?.code))error(e.code.toLowerCase());
    if(/^(?:EACCES|ENOENT|bad_input|bad_key|bad_model|bad_json|no_key|no_credit|offline|refused|rate_limited|storage_error|ai_error|http_\d{3}|video_(decode|changed|limit|unread))$/.test(e?.code))throw e;
    error('video_error');
  }finally{videoBusy=false;}
}
async function dispatch(method,args){
  switch(method){
    case 'os.homedir':return home;
    case 'window.getBounds':return win.getBounds();
    case 'window.show':if(!testHome)win.show();return;
    case 'Menu.popup':return popup(args[0]);
    case 'ai.get':return ai.get();
    case 'ai.set':return ai.set(args[0]);
    case 'ai.test':return ai.test();
    case 'ai.json':return ai.json(...args);
    case 'ai.video':return analyzeVideo(args);
    case 'spawn':return run(...args);
    case 'kill':tasks.get(args[0])?.abort();return true;
    case 'maple':
      if(args.length>2 || closing)error('EINVAL','声音窗口已关闭或参数无效');
      return maple.request(...args);
    case 'defaultLibrary':return defaultLibrary;
    case 'grantDrop':{
      const granted=[];
      for(const p of args[0]){try{granted.push(files.grant(p));}catch{ /* Refused paths remain inaccessible. */ }}
      sources.acceptDrop(granted);
      return;
    }
    case 'sources.list':return sources.list();
    case 'sources.pick':return sources.pick();
    case 'sources.cancel':return sources.cancel();
    case 'sources.add':return sources.add(args[0],args[1]!==false);
    case 'sources.remove':return sources.remove(args[0]);
    case 'sources.scan':return cleanup.scan();
    case 'sources.recycleLog':return cleanup.log();
    case 'sources.recycle':{
      const [requested,enable]=args;
      const live=await sources.list();
      const selected=live.find(s=>s.kind==='folder'&&!s.legacy&&s.path===requested);
      if(!selected||typeof enable!=='boolean'||closing)error('EINVAL','请选择已授权的项目目录');
      if(enable&&!selected.autoRecycle){
        const before=files.library();
        const reply=await dialog.showMessageBox(win,{type:'question',title:'自动回收制作缓存',
          message:'允许 Slate 在此目录自动回收已核验的制作缓存？',
          detail:path.normalize(selected.path)+'\n\n仅处理已登记的代理视频、多格视频拼图和工具缓存。保留所有独立帧，包括连续编号的单帧。需与原件校验一致、72 小时未变且未检出引用。文件只送至 Windows 回收站，不会自动清空。部分剪辑软件的引用无法从文件中识别。',
          buttons:['取消','开启自动回收'],defaultId:0,cancelId:0,noLink:true});
        if(reply.response!==1||before!==files.library()||closing)return sources.list();
        if(!(await sources.list()).some(s=>s.path===selected.path&&s.createdAt===selected.createdAt))error('ECANCELED','授权已变化');
      }
      const next=await sources.setRecycle(selected.path,enable);cleanup.reset();return next;
    }
    case 'exportTray':{
      const result=await exportTray(args[0],{files,sources,dialog,win,home,data});
      if(result.count)await shell.openPath(path.normalize(result.dir));
      return result;
    }
    case 'pickFolder':{
      const [title,buttonLabel,start]=args;
      const selected=await dialog.showOpenDialog(win,{title,buttonLabel,defaultPath:start||home,
        properties:['openDirectory','createDirectory','dontAddToRecent']});
      return selected.canceled || !selected.filePaths.length ? '' : files.grant(selected.filePaths[0],'library');
    }
    case 'startDrag':{
      const [paths,preview]=args;
      if(!Array.isArray(paths)||!paths.length||paths.length>500)error('EINVAL','一次最多拖出 500 个文件');
      const list=paths.map(p=>path.normalize(files.check(p)));
      let image=nativeImage.createFromPath(icon);
      if(preview)try{
        const p=files.check(preview);
        if(/\/\.director\/thumbs\/[^/]+\.png$/i.test(p)){
          const thumb=nativeImage.createFromPath(p);
          if(!thumb.isEmpty())image=thumb;
        }
      } catch{}
      win.webContents.startDrag({files:list,file:list[0],icon:image.resize({width:64})});
      return true;
    }
  }
  if(typeof method==='string' && /^(fs|shell)\.[a-zA-Z]+$/.test(method)){
    const [group,key]=method.split('.');
    if(Object.hasOwn(files[group],key))return files[group][key](...args);
  }
  error();
}
function wireIPC(){
  ipcMain.handle('slate',async(event,method,...args)=>{
    try{
      if(!trusted(event))error();
      return {ok:true,value:await dispatch(method,args)};
    }catch(e){
      const code=typeof e.code==='string'?e.code:'EIO';
      const message=method?.startsWith('ai.')?code:String(e.message||code);
      return {ok:false,error:{code,message}};
    }
  });
  ipcMain.on('slate-closed',e=>{if(trusted(e)&&closing)finishClose();});
  ipcMain.on('slate-close-failed',e=>{if(trusted(e)&&closing)closeError();});
}
function finishClose(){
  clearTimeout(pendingClose);
  if(win && !win.isDestroyed())win.destroy();
}
function closeError(){
  if(!closing || !win || win.isDestroyed())return;
  clearTimeout(pendingClose);closing=false;
  if(testHome){console.error('Slate: test save failed');finishClose();return;}
  const pick=dialog.showMessageBoxSync(win,{type:'warning',title:'Slate · 导演素材库',message:'素材库修改尚未确认保存',
    detail:'请确认磁盘可用并留有空间。强制关闭可能丢失最近的标签或排序。',buttons:['返回素材库','重试保存','强制关闭'],defaultId:0,cancelId:0});
  if(pick===2)finishClose();
  else if(pick===1)win.close();
}
async function launch(){
  Menu.setApplicationMenu(null);
  files=createFiles({home,defaultLibrary,userData:data,shell});
  sources=createSources({dir:data,home,dialog,files,getWindow:()=>win,
    legacyWatch:previousWatch(files,home),visibleHelper:path.join(resources,'SlateClipboard.exe')});
  await sources.init();
  cleanup=createCleanup({dir:data,files,sources,shell,ffmpeg:path.join(resources,'media','ffmpeg.exe'),helper:path.join(resources,'SlateClipboard.exe'),closing:()=>closing});
  maple=createMaple({
    reveal:file=>shell.showItemInFolder(file),
    drag:list=>win.webContents.startDrag({files:list,file:list[0],icon:nativeImage.createFromPath(icon).resize({width:64})})
  });
  app.once('will-quit',()=>maple.close());
  serve(protocol,files.check,maple.media);
  wireIPC();
  const ses=session.defaultSession;
  ses.setPermissionRequestHandler((wc,permission,cb)=>cb(false));
  ses.setPermissionCheckHandler(()=>false);
  ses.on('will-download',event=>event.preventDefault());
  win=new BrowserWindow({title:'Slate · 导演素材库',icon,width:1440,height:930,minWidth:890,minHeight:600,
    titleBarStyle:'hidden',titleBarOverlay:{color:'#00000000',symbolColor:'#F4F7FA',height:32},
    backgroundColor:'#080C11',show:false,autoHideMenuBar:true,webPreferences:{
      preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,
      webSecurity:true,webviewTag:false,spellcheck:false,backgroundThrottling:false,devTools:!app.isPackaged
    }});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',(e,url)=>{if(url!==page)e.preventDefault();});
  win.webContents.on('will-attach-webview',event=>event.preventDefault());
  win.webContents.on('before-input-event',(e,key)=>{
    if(key.key==='F5' || key.control && key.key.toLowerCase()==='r')e.preventDefault();
    if(key.control && ['+','=','-','0'].includes(key.key) && key.type==='keyDown'){
      e.preventDefault();const wc=win.webContents;
      wc.setZoomLevel(key.key==='0'?0:Math.max(-2,Math.min(3,wc.getZoomLevel()+(key.key==='-'?-0.5:0.5))));
    }
  });
  win.once('ready-to-show',()=>{if(!testHome)win.show();});
  win.on('close',event=>{
    if(win.webContents.isCrashed()||win.webContents.getURL()!==page)return;
    event.preventDefault();
    if(closing)return;
    closing=true;
    pendingClose=setTimeout(closeError,12000);
    win.webContents.send('slate-close');
  });
  win.on('closed',()=>{maple.close();clearTimeout(pendingClose);for(const ctrl of tasks.values())ctrl.abort();win=null;});
  return win.loadURL(page);
}
if(!app.requestSingleInstanceLock())app.quit();
else{
  app.on('second-instance',()=>{if(win){if(win.isMinimized())win.restore();win.show();win.focus();}});
  app.on('window-all-closed',()=>app.quit());
  app.whenReady().then(async()=>{
    ai=createAI({dir:data,safeStorage});
    await launch();
  }).catch(e=>{
    if(testHome)console.error(e.message);
    else dialog.showErrorBox('Slate 启动失败',String(e.message));
    app.exit(1);
  });
}
