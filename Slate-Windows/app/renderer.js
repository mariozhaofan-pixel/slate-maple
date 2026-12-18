// Keep Blobs, Error.code, menu callbacks and child process listeners in the page's realm.
(() => {
  'use strict';
  const host = window.slateHost;
  if (!host) throw new Error('Slate 启动失败，未连接 Windows 主进程');

  async function call(method, ...args) {
    const reply = await host.request(method, ...args);
    if (reply?.ok) return reply.value;
    const message = String(reply?.error?.message || reply?.error?.code || 'IPC error');
    const code = reply?.error?.code || /^([A-Z0-9_]+):/.exec(message)?.[1] || 'EIO';
    throw Object.assign(new Error(message), { code });
  }
  const method = name => (...args) => call(name, ...args);
  const noop = async () => {};
  const fs = {};
  for (const name of ['readFile', 'writeFile', 'appendFile', 'readdir', 'stat', 'lstat',
    'exists', 'mkdir', 'rm', 'rmdir', 'rename', 'copyFile', 'realpath']) {
    fs[name] = method('fs.' + name);
  }

  let seq = 0;
  function spawn(cmd, args = []) {
    const id = 'p' + (++seq);
    const listeners = new Map();
    const listen = (name, fn) => {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    };
    const emit = (name, ...arg) => {
      for (const fn of listeners.get(name) || []) fn(...arg);
    };
    const stream = name => ({ on(type, fn) { if (type === 'data') listen(name, fn); } });
    let done = false;
    const proc = {
      pid: Promise.resolve(seq),
      stdout: stream('stdout'), stderr: stream('stderr'),
      stdin: { write: async () => false, end: noop },
      on(name, fn) { listen(name, fn); return proc; },
      kill: () => done ? Promise.resolve(false) : call('kill', id)
    };
    call('spawn', id, cmd, args.map(String)).then(result => {
      done = true;
      if (result.out) emit('stdout', result.out);
      if (result.err) emit('stderr', result.err);
      emit('exit', result.code, null);
      emit('close', result.code, null);
    }, err => {
      done = true;
      emit('error', err);
      emit('close', -1, null);
    });
    return proc;
  }

  async function popup(items = []) {
    const flat = items.map(item => item === '-' || item?.type === 'separator'
      ? { type: 'separator', sep: true }
      : { label: String(item.label || ''), enabled: item.enabled !== false });
    const selected = await call('Menu.popup', flat);
    if (Number.isInteger(selected) && selected >= 0 && flat[selected]?.enabled) {
      await items[selected].click?.();
    }
  }

  const desktop = {
    fs, childProcess: { spawn },
    install: { state: async () => 'installed' },
    permissions: {
      state: async k => k ? 'granted' : { 'full-access': 'granted' },
      request: async () => ({ 'full-access': 'granted' }), manage: noop
    },
    window: {
      getBounds: method('window.getBounds'), show: method('window.show'),
      getOptions: async () => ({ applied: {}, options: {} }),
      setOptions: async options => ({ applied: 'now', reloading: false, options }),
      hide: noop, place: async () => ({})
    },
    Menu: { popup, setApplicationMenu: noop },
    app: { dock: { setIcon: noop, setBadge: noop } },
    os: { homedir: method('os.homedir'), platform: async () => 'win32' },
    shell: {
      openPath: method('shell.openPath'), showItemInFolder: method('shell.showItemInFolder'),
      trashItem: method('shell.trashItem'), openExternal: noop
    }
  };

  const limits = () => ({ maxPromptBytes: 262144, images: {
    maxCount: 5, maxInputBytes: 20000000, mediaTypes: ['image/png', 'image/jpeg']
  } });
  function readImage(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ type: blob.type, b64: String(reader.result).split(',')[1] });
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function json(prompt, opts = {}) {
    const blobs = opts.images || [];
    const { maxCount, maxInputBytes, mediaTypes } = limits().images;
    if (blobs.length > maxCount || blobs.some(b => b.size > maxInputBytes || !mediaTypes.includes(b.type))) {
      throw Object.assign(new Error('图片格式或大小不受支持'), { code: 'bad_image' });
    }
    const images = await Promise.all(blobs.map(readImage));
    const task = ['image', 'text', 'search', 'video', 'review', 'compare'].includes(opts.task)
      ? opts.task : images.length ? 'image' : 'text';
    const request = { images, task };
    if (task === 'review' && opts.followup === true) request.followup = true;
    return call('ai.json', String(prompt), request);
  }
  const sample = Object.freeze({ json, limits: async () => limits() });
  window.claude = Object.freeze({
    mac: true,
    use: async name => name === 'desktop' ? desktop : name === 'sample' ? sample : null,
    ai: Object.freeze({ get: method('ai.get'), set: method('ai.set'), test: method('ai.test'),
      video: method('ai.video') })
  });
  window.slate = Object.freeze({
    pickFolder: method('pickFolder'), defaultLibrary: method('defaultLibrary'),
    pathForFile: host.pathForFile, onBeforeClose: host.onBeforeClose,
    mediaURL: path => 'slate-media://local/' + encodeURIComponent(path),
    maple: (op,data={}) => call('maple',op,data),
    startDrag: method('startDrag'), exportTray: method('exportTray'),
    sources: Object.freeze({
      list: method('sources.list'), pick: method('sources.pick'), add: method('sources.add'),
      remove: method('sources.remove'), scan: method('sources.scan'), cancel: method('sources.cancel'),
      recycle: method('sources.recycle'), recycleLog: method('sources.recycleLog')
    })
  });
})();
