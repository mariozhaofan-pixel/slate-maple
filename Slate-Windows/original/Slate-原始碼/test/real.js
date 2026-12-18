// 真機測試用的 runtime：desktop API 透過 real_bridge.py 接到真的檔案系統和真的 macOS 工具。
// 只有 Claude 的回覆（sample）是假的：照檔名和類型給一個固定答案，並記下每次有沒有收到圖。
(() => {
  const B = window.__BRIDGE; // {url, token, home}
  const call = async (op, a = {}) => {
    const r = await fetch(B.url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ token: B.token, op, ...a }) });
    const j = await r.json(); if (j.error) throw new Error(j.error); return j.result;
  };
  const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); };
  const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const fs = {
    async readFile(path, enc) { const r = await call('readFile', { path, enc }); return enc === 'utf8' ? r.text : enc === 'base64' ? r.b64 : fromB64(r.b64); },
    async writeFile(path, data) { return call('writeFile', typeof data === 'string' ? { path, text: data } : { path, b64: toB64(data) }); },
    async appendFile() {},
    readdir: path => call('readdir', { path }), stat: path => call('stat', { path }), lstat: path => call('lstat', { path }), exists: path => call('exists', { path }),
    mkdir: (path, o) => call('mkdir', { path, recursive: !!o?.recursive }), rm: (path, o) => call('rm', { path, recursive: !!o?.recursive, force: !!o?.force }), rmdir: path => call('rmdir', { path }),
    rename: (from, to) => call('rename', { from, to }), copyFile: (from, to) => call('copyFile', { from, to }), realpath: path => call('realpath', { path }),
  };
  const spawn = (cmd, args = []) => {
    const id = Math.random().toString(36).slice(2), h = { data: [], err: [], close: [], exit: [], error: [] };
    const proc = { pid: Promise.resolve(1), stdout: { on: (e, f) => h.data.push(f) }, stderr: { on: (e, f) => h.err.push(f) }, stdin: { write: async () => {}, end: async () => {} },
      on: (e, f) => (h[e] || (h[e] = [])).push(f), kill: () => call('kill', { id }) };
    call('spawn', { id, cmd, args }).then(r => { if (r.stdout) h.data.forEach(f => f(r.stdout)); if (r.stderr) h.err.forEach(f => f(r.stderr)); h.exit.forEach(f => f(r.code, r.signal)); h.close.forEach(f => f(r.code, r.signal)); },
      e => h.error.forEach(f => f(e)));
    return proc;
  };
  const desktop = {
    install: { state: async () => 'installed' },
    permissions: { state: async (n) => n ? 'granted' : {}, request: async () => ({ 'full-access': 'granted' }), manage: async () => {} },
    window: { setOptions: async (o) => ({ applied: 'now', reloading: false, options: o }), getOptions: async () => ({ options: {}, applied: {} }), place: async () => ({}), show: async () => {}, hide: async () => {} },
    Menu: { popup: async () => {}, setApplicationMenu: async () => {} },
    app: { dock: { setIcon: async () => ({ written: true }), setBadge: async () => true } },
    fs, childProcess: { spawn }, os: { homedir: async () => B.home, platform: async () => 'darwin' },
    shell: { openPath: path => call('open', { path }), showItemInFolder: path => call('open', { path }), trashItem: path => call('trash', { path }) },
  };
  window.__prompts = [];
  const sample = async () => ({ text: 'ok', truncated: false });
  sample.json = async (prompt, opts) => {
    const m = prompt.match(/檔名：「([^」]+)」/), name = m ? m[1] : '';
    window.__prompts.push({ name, imgs: opts?.images?.length || 0, bytes: (opts?.images || []).map(b => b.size), types: (opts?.images || []).map(b => b.type) });
    if (prompt.includes('使用者在自己的素材庫裡找')) return [];
    const ext = (name.split('.').pop() || '').toLowerCase();
    const cat = /角色|iphone/i.test(name) ? 'char' : ['mp4', 'mov', 'webm', 'mkv'].includes(ext) ? (/成片/.test(name) ? 'final' : 'clip') : 'scene';
    return { cat, proj: 'other', chars: [], desc: name.replace(/\.[^.]+$/, '').slice(0, 20), label: '', tags: ['測試'], conf: 0.9 };
  };
  sample.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: 5, maxInputBytes: 2e7, mediaTypes: ['image/png', 'image/jpeg'] } });
  window.claude = { use: async (n) => n === 'desktop' ? desktop : n === 'sample' ? sample : null };
})();
