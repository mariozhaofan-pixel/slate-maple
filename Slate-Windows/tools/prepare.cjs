'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const child = require('node:child_process');
const root = path.resolve(__dirname,'..');
process.chdir(root);
fs.mkdirSync('build/media',{recursive:true});
const read = x=>fs.readFileSync(x,'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
let html = read('original/Slate-原始碼/index.html');
html = require('./ui.cjs')(require('./workflow.cjs')(html));
html = require('./offline-guard.cjs')(html);
html = require('./link-sync.cjs')(html);
html = require('./link-rules.cjs')(html);
html = require('./virtual-library.cjs')(html);
html = require('./sources-ui.cjs')(html);
html = require('./cast-search.cjs')(html);
html = require('./cast-context.cjs')(html);
html = require('./route-tasks.cjs')(html);
html = require('./video-action.cjs')(html);
html = require('./win-frame.cjs')(html);
html = require('./win-navigation.cjs')(html);
html = require('./maple-ui.cjs')(html);
html = require('./director-ui.cjs')(html);
html = require('./director.cjs')(html);
// Serve the original UI from the private app origin. No arbitrary inline scripts.
html = html.replace(/<script type="text\/plain" id="drag-helper">[\s\S]*?<\/script>/i,'')
  .replace(/<meta name="claude:search".*?>/,'')
  .replace(/<script>([\s\S]*?)<\/script>/, (_,body)=>{
     new vm.Script(body,{filename:'library.js'});
     fs.writeFileSync('app/library.js',body);
     return '<script src="./renderer.js"></script>\n<script src="./library.js"></script>';
  });
if (!html.includes('src="./library.js"') || !html.includes('window.slate') && !read('app/library.js').includes('window.slate')) throw Error('UI generation failed');
fs.writeFileSync('app/index.html',html);
const csc = path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
child.execFileSync(csc,['/nologo','/optimize+','/target:exe','/reference:System.Windows.Forms.dll','/out:'+path.resolve('build/SlateClipboard.exe'),path.resolve('tools/SlateClipboard.cs')],{windowsHide:true,stdio:'inherit'});
for (const tool of ['ffmpeg','ffprobe']) {
  const dest = 'build/media/'+tool+'.exe';
  if (fs.existsSync(dest)) continue;
  const bin = process.env[tool.toUpperCase()] || child.execFileSync(path.join(process.env.SystemRoot,'System32/where.exe'),[tool+'.exe'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/)[0];
  fs.copyFileSync(bin,dest,fs.constants.COPYFILE_EXCL);
}
console.log('Windows UI, clipboard and media tools ready');

