'use strict';
// Build from a clean staging tree, never from the project or an existing install.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const asar = require('@electron/asar');
const { path7za } = require('7zip-bin');
const root = path.resolve(__dirname, '..');
const cache = path.join(root, 'build', 'installer');
const dist = path.join(root, 'dist');
const version = require('../package.json').version;
const folder = 'Slate-win32-x64';
const setup = `Slate-Setup-${version}-x64.exe`;
const portable = `Slate-Portable-${version}-x64.zip`;
const icon = path.join(root, 'assets', 'Slate.ico');
const run = (file, args, opts = {}) => execFileSync(file, args, { windowsHide: true, stdio: 'inherit', ...opts });
const write = (file, text) => fs.writeFileSync(file, text, 'utf8');
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function copy(src, dst) {
  if (!fs.lstatSync(src).isFile()) throw Error('Not a regular file: ' + src);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
}
function checkContent(file) {
  if (/sk-(?:proj-|svcacct-)?[\w-]{30,}/.test(fs.readFileSync(file, 'utf8'))) {
    throw Error('Potential secret in ' + path.basename(file));
  }
}
async function stage(work) {
  const pkg = path.join(work, 'payload');
  const out = path.join(work, folder);
  const res = path.join(out, 'resources');
  const electron = path.dirname(require('electron'));
  const src = path.join(root, 'app');
  for (const name of fs.readdirSync(src).filter(name => /^[\w.-]+\.(?:c?js|html)$/.test(name))) {
    checkContent(path.join(src, name));
    copy(path.join(src, name), path.join(pkg, 'app', name));
  }
  for (const name of ['main.cjs','preload.cjs','renderer.js','index.html','media.cjs','files.cjs','ai.cjs'])
    fs.accessSync(path.join(pkg, 'app', name));
  copy(icon, path.join(pkg, 'assets', 'Slate.ico'));
  write(path.join(pkg, 'package.json'), JSON.stringify({
    name: 'slate-director-windows', productName: 'Slate', version, main: 'app/main.cjs'
  }));
  fs.mkdirSync(res, { recursive: true });
  await asar.createPackage(pkg, path.join(res, 'app.asar'));
  for (const name of fs.readdirSync(electron)) {
    if (!/^(?:LICENSE|LICENSES\.chromium\.html|version|vk_swiftshader_icd\.json|[\w.-]+\.(?:dll|bin|pak|dat))$/.test(name)) continue;
    copy(path.join(electron, name), path.join(out, name));
  }
  for (const name of ['zh-CN.pak','zh-TW.pak','en-US.pak','ja.pak'])
    copy(path.join(electron, 'locales', name), path.join(out, 'locales', name));
  const exe = path.join(out, 'Slate.exe');
  copy(path.join(electron, 'electron.exe'), exe);
  const { resedit } = await import(pathToFileURL(path.join(path.dirname(require.resolve('@electron/packager')), 'resedit.js')));
  await resedit(exe, { iconPath: icon, fileVersion: version, productVersion: version, productName:'Slate 导演素材库',
    win32Metadata: { CompanyName: 'Slate', FileDescription: 'Slate 导演素材库',
      OriginalFilename: 'Slate.exe', InternalName: 'Slate' } });
  copy(path.join(root,'build','SlateClipboard.exe'), path.join(res,'SlateClipboard.exe'));
  for (const name of ['ffmpeg.exe','ffprobe.exe'])
    copy(path.join(root,'build','media',name), path.join(res,'media',name));
  copy(path.join(root,'assets','FFmpeg-LICENSE.txt'), path.join(res,'media','FFmpeg-LICENSE.txt'));
  const guide = path.join(root,'使用说明.md');
  if (fs.existsSync(guide)) { checkContent(guide); copy(guide, path.join(out,'使用说明.md')); }
}
// NSIS release hash pinned to electron-builder's nsis@1.2.1 toolset.
function nsis(work) {
  const filename = 'nsis-bundle-3.12.tar.gz';
  const archive = path.join(cache, filename);
  const expected = '56997fdefe25e7928a1a68b4583d08b240b66cf660234053b20131a74cc082f4';
  const system = path.join(process.env.SystemRoot, 'System32');
  if (!fs.existsSync(archive) || sha256(archive) !== expected) {
    run(path.join(system, 'curl.exe'), ['--fail', '--silent', '--show-error', '--location', '--proto', '=https',
      '--retry','2', '--output', archive, 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis@1.2.1/' + filename]);
  }
  if (sha256(archive) !== expected) throw Error('NSIS toolset checksum mismatch');
  run(path.join(system, 'tar.exe'), ['-xf', archive, '-C', work, 'nsis-bundle/windows']);
  const nsisDir = path.join(work, 'nsis-bundle', 'windows');
  // Uninstall only files in the original payload. Never recursively remove a folder.
  const files = [], dirs = [];
  function enumerate(relative) {
    for (const entry of fs.readdirSync(path.join(work,folder,relative), {withFileTypes:true})) {
      const sub = path.join(relative,entry.name);
      if (entry.isDirectory()) { enumerate(sub); dirs.push(sub); }
      else if (entry.isFile()) files.push(sub);
      else throw Error('Unexpected link in payload');
    }
  }
  enumerate('');
  copy(icon, path.join(work,'Slate.ico'));
  const reg = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SlateDirector';
  const script = String.raw`Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor zlib
!include "MUI2.nsh"
Name "Slate 导演素材库"
OutFile "${setup}"
InstallDir "$LOCALAPPDATA\Programs\SlateDirector"
VIProductVersion "${version}.0"
VIAddVersionKey "ProductName" "Slate 导演素材库"
VIAddVersionKey "ProductVersion" "${version}"
VIAddVersionKey "FileDescription" "Slate 导演素材库安装程序"
VIAddVersionKey "FileVersion" "${version}"
VIAddVersionKey "LegalCopyright" "Slate"
!define MUI_ICON "Slate.ico"
!define MUI_UNICON "Slate.ico"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${folder}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Slate 导演素材库.lnk" "$INSTDIR\Slate.exe"
  CreateShortcut "$SMPROGRAMS\Slate 导演素材库.lnk" "$INSTDIR\Slate.exe"
  WriteRegStr HKCU "${reg}" "DisplayName" "Slate 导演素材库"
  WriteRegStr HKCU "${reg}" "DisplayVersion" "${version}"
  WriteRegStr HKCU "${reg}" "DisplayIcon" "$INSTDIR\Slate.exe"
  WriteRegStr HKCU "${reg}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${reg}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${reg}" "NoModify" 1
  WriteRegDWORD HKCU "${reg}" "NoRepair" 1
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\Slate 导演素材库.lnk"
  Delete "$SMPROGRAMS\Slate 导演素材库.lnk"
  DeleteRegKey HKCU "${reg}"
${files.map(name => '  Delete "$INSTDIR\\' + name + '"').join('\n')}
${dirs.map(name => '  RMDir "$INSTDIR\\' + name + '"').join('\n')}
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
`;
  write(path.join(work,'setup.nsi'),script);
  run(path.join(nsisDir,'makensis.exe'), ['/INPUTCHARSET','UTF8','/V2','setup.nsi'],
    { cwd:work, env: { ...process.env, NSISDIR: nsisDir } });
}
function archives(work) {
  run(path7za,['a','-tzip','-mx=1','-mcu=on','-bso0', portable,folder], {cwd:work});
  run(path7za,['t','-bso0',portable], {cwd:work});
  nsis(work);
}
function publish(work, name) {
  const target = path.join(dist, name);
  if (fs.existsSync(target)) {
    const info = fs.lstatSync(target);
    if (info.isSymbolicLink() || (name === folder
      ? !info.isDirectory() || !fs.existsSync(path.join(target,'resources','app.asar')) || !fs.existsSync(path.join(target,'Slate.exe'))
      : !info.isFile())) throw Error('Unexpected destination: ' + target);
    fs.renameSync(target, path.join(work,'previous-' + name));
  }
  try { fs.renameSync(path.join(work,name),target); }
  catch (err) {
    if (fs.existsSync(path.join(work,'previous-' + name))) fs.renameSync(path.join(work,'previous-' + name),target);
    throw err;
  }
  console.log(target);
}
async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Expected Windows x64 and a numeric release version');
  fs.mkdirSync(cache, { recursive:true });
  const work = fs.mkdtempSync(path.join(cache,'stage-'));
  try {
    if (process.argv.includes('--selftest')) {
      fs.mkdirSync(path.join(work,folder,'resources'), {recursive:true});
      write(path.join(work,folder,'resources','测试文件.txt'),'Slate');
      archives(work);
      if (fs.statSync(path.join(work,setup)).size < 10000) throw Error('Installer not produced');
      console.log('NSIS and ZIP self-test passed');
      return;
    }
    await stage(work);
    const onlyDir = process.argv.includes('--dir');
    if (!onlyDir) archives(work);
    fs.mkdirSync(dist, { recursive:true });
    if (fs.realpathSync.native(dist) !== path.join(fs.realpathSync.native(root),'dist')) throw Error('Unexpected output path');
    publish(work,folder);
    if (!onlyDir) { publish(work,portable); publish(work,setup); }
  } finally {
    const real = fs.realpathSync.native(work);
    if (path.dirname(real) === fs.realpathSync.native(cache) && /^stage-[\w-]{6}$/.test(path.basename(real)))
      fs.rmSync(real,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
