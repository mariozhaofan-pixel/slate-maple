'use strict';

// Keep ipcRenderer, path grants and the close acknowledgement in the isolated world.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const methods = new Set([
  'fs.readFile', 'fs.writeFile', 'fs.appendFile', 'fs.readdir', 'fs.stat',
  'fs.lstat', 'fs.exists', 'fs.mkdir', 'fs.rm', 'fs.rmdir', 'fs.rename',
  'fs.copyFile', 'fs.realpath', 'shell.openPath', 'shell.showItemInFolder',
  'shell.trashItem', 'os.homedir', 'Menu.popup', 'window.getBounds',
  'window.show', 'ai.get', 'ai.set', 'ai.test', 'ai.json', 'ai.video', 'spawn', 'kill',
  'pickFolder', 'defaultLibrary', 'maple', 'startDrag', 'exportTray',
  'sources.list','sources.pick','sources.add','sources.remove','sources.scan','sources.cancel','sources.recycle','sources.recycleLog'
]);

function pathForFile(file) {
  try {
    return webUtils.getPathForFile(file).replaceAll('\\', '/');
  } catch {
    return '';
  }
}

let grants = Promise.resolve();
function grantFiles(event) {
  if (!event.isTrusted) return;
  const files = event.type === 'drop' ? event.dataTransfer?.files :
    event.target instanceof HTMLInputElement && event.target.type === 'file' && event.target.files;
  if (!files?.length) return;
  const paths = [...new Set(Array.from(files, pathForFile).filter(Boolean))];
  if (!paths.length) return;
  // Only an actual OS selection or drop may confer access to original files.
  grants = grants.then(() => ipcRenderer.invoke('slate', 'grantDrop', paths))
    .then(() => undefined, () => undefined);
}
window.addEventListener('drop', grantFiles, true);
window.addEventListener('change', grantFiles, true);

let onClose;
ipcRenderer.on('slate-close', async () => {
  try {
    await onClose?.();
  } catch {
    ipcRenderer.send('slate-close-failed');
    return;
  }
  ipcRenderer.send('slate-closed');
});

contextBridge.exposeInMainWorld('slateHost', {
  async request(method, ...args) {
    if (!methods.has(method)) return { ok: false, error: { code: 'EACCES', message: 'EACCES: 不允许的操作' } };
    if (method.startsWith('fs.') || method.startsWith('shell.') || method.startsWith('sources.')) await grants;
    return ipcRenderer.invoke('slate', method, ...args);
  },
  pathForFile,
  onBeforeClose(callback) {
    if (typeof callback !== 'function') throw new TypeError('Expected a close callback');
    onClose = callback;
  }
});
