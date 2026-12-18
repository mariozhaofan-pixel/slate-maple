// Slate Mac 版的橋：在頁面載入前跑，提供跟 Claude artifact runtime 一樣形狀的 window.claude.use('desktop')。
// 所有事情都轉給外殼（Slate.swift）做；index.html 不用改。
(() => {
  const H = window.webkit.messageHandlers.slate;
  const mkErr = (m) => { const e = new Error(String(m)); const c = /^([A-Z]{3,12}):/.exec(e.message); if (c) e.code = c[1]; return e; };
  const call = (op, a = {}) => H.postMessage({ op, ...a }).catch(e => { throw mkErr(e && e.message || e); });

  // 頁面在螢幕上的位移（跟 index.html 的算法一樣：screenX − clientX），拖曳小幫手的座標要換回頁面座標
  const OFF = { x: 0, y: 0 };
  document.addEventListener('mousemove', e => { OFF.x = e.screenX - e.clientX; OFF.y = e.screenY - e.clientY; }, { capture: true, passive: true });

  const b64 = (u8) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1)); r.onerror = () => rej(r.error); r.readAsDataURL(new Blob([u8])); });
  const CHUNK = 8 << 20;

  const fs = {
    async readFile(path, enc) {
      if (enc === 'utf8' || enc === 'utf-8') return call('readText', { path });
      const r = await fetch('slate://app/__fs?p=' + encodeURIComponent(path));
      if (!r.ok) throw mkErr(await r.text());
      const u8 = new Uint8Array(await r.arrayBuffer());
      if (enc === 'base64') return b64(u8);
      return u8;
    },
    async writeFile(path, data, enc) {
      if (typeof data === 'string') return call('writeText', { path, text: data });
      const u8 = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data);
      if (!u8.length) return call('writeChunk', { path, b64: '', append: false });
      for (let i = 0; i < u8.length; i += CHUNK) await call('writeChunk', { path, b64: await b64(u8.subarray(i, i + CHUNK)), append: i > 0 });
    },
    async appendFile(path, data) { return call('appendText', { path, text: String(data) }); },
    readdir: path => call('readdir', { path }), stat: path => call('stat', { path }), lstat: path => call('lstat', { path }), exists: path => call('exists', { path }),
    mkdir: (path, o) => call('mkdir', { path, recursive: !!o?.recursive }), rm: (path, o) => call('rm', { path, recursive: !!o?.recursive, force: !!o?.force }), rmdir: path => call('rmdir', { path }),
    rename: (from, to) => call('rename', { from, to }), copyFile: (from, to) => call('copyFile', { from, to }), realpath: path => call('realpath', { path }),
  };

  // 子程序。外殼用事件把輸出送回來：__slateProc(id, 種類, 資料)
  const PROCS = new Map();
  let seq = 0;
  window.__slateProc = (id, ev, data, sig) => {
    const p = PROCS.get(id); if (!p) return;
    if (ev === 'out') { let d = data; if (p.helper) d = fixHelperOut(d); p.h.data.forEach(f => f(d)); }
    else if (ev === 'err') p.h.err.forEach(f => f(data));
    else if (ev === 'error') { PROCS.delete(id); p.h.error.forEach(f => f(mkErr(data))); }
    else if (ev === 'exit') { PROCS.delete(id); p.h.exit.forEach(f => f(data, sig || null)); p.h.close.forEach(f => f(data, sig || null)); }
  };
  // 拖曳小幫手：外殼回報的座標是頁面座標，換回螢幕座標（index.html 會再扣掉同一個位移）
  function fixHelperOut(d) {
    return String(d).split('\n').map(l => { if (!l) return l; try { const m = JSON.parse(l); if (m.x != null) { m.x += OFF.x; m.y += OFF.y; } return JSON.stringify(m); } catch (e) { return l; } }).join('\n');
  }
  function fixHelperIn(s) {
    return String(s).split('\n').map(l => { if (!l) return l; try { const m = JSON.parse(l); if (m.cmd === 'show') { m.x -= OFF.x; m.y -= OFF.y; } return JSON.stringify(m); } catch (e) { return l; } }).join('\n');
  }
  const spawn = (cmd, args = []) => {
    const id = 'p' + (++seq);
    const h = { data: [], err: [], close: [], exit: [], error: [] };
    const helper = cmd === '/usr/bin/osascript' && args.some(a => String(a).includes('SlateDragView'));
    let pidRes; const pid = new Promise(r => pidRes = r);
    const proc = {
      pid, helper, h,
      stdout: { on: (e, f) => { if (e === 'data') h.data.push(f); } },
      stderr: { on: (e, f) => { if (e === 'data') h.err.push(f); } },
      stdin: { write: (s) => call('stdin', { id, data: helper ? fixHelperIn(s) : String(s) }), end: () => call('stdinEnd', { id }) },
      on: (e, f) => (h[e] || (h[e] = [])).push(f),
      kill: (sig) => call('kill', { id, sig: sig || 'SIGTERM' }),
    };
    PROCS.set(id, proc);
    call('spawn', { id, cmd, args: args.map(String), helper }).then(p => pidRes(p), e => { pidRes(0); window.__slateProc(id, 'error', e.message); });
    return proc;
  };

  // 選單：外殼畫原生選單，回傳按了第幾個
  async function popup(items) {
    const flat = (items || []).map(it => it === '-' || it?.type === 'separator' ? { sep: true } : { label: String(it.label || ''), enabled: it.enabled !== false });
    const i = await call('menu', { items: flat });
    if (i >= 0) { const it = items[i]; try { it?.click?.(); } catch (e) { console.warn(e); } }
  }

  async function setIcon(x) {
    let url = x;
    if (x && x.toDataURL) url = x.toDataURL('image/png');
    else if (x instanceof Blob) url = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(x); });
    return call('icon', { url: String(url) });
  }

  const desktop = {
    install: { state: async () => 'installed' },
    permissions: { state: async (n) => n ? 'granted' : { 'full-access': 'granted' }, request: async () => ({ 'full-access': 'granted' }), manage: async () => {} },
    window: {
      setOptions: async (o) => ({ applied: 'now', reloading: false, options: o }),
      getOptions: async () => ({ options: {}, applied: { vibrancy: 'hud' } }),
      getBounds: () => call('winBounds'), show: () => call('winShow'), hide: async () => {}, place: async () => ({}),
    },
    Menu: { popup, setApplicationMenu: async () => {} },
    app: { dock: { setIcon, setBadge: (t) => call('badge', { text: String(t || '') }) } },
    fs, childProcess: { spawn },
    os: { homedir: () => call('homedir'), platform: async () => 'darwin' },
    shell: { openPath: path => call('open', { path }), showItemInFolder: path => call('reveal', { path }), trashItem: path => call('trash', { path }), openExternal: async () => {} },
  };

  // AI：跟 artifact 的 sample 同樣的形狀。外殼用使用者在設定裡填的服務商和金鑰去問（Claude 預設，或 OpenAI 相容的服務）。
  // 錯誤一律是 {code}：no_key、bad_key、bad_model → 頁面關掉 AI；rate_limited、no_credit、offline → 暫停；refused → 這個素材改用規則。
  const aiErr = (e) => { const c = String(e && e.message || e).replace(/^Error:\s*/, '').trim(); const o = new Error(c); o.code = /^[a-z_0-9]+$/.test(c) ? c : 'ai_error'; return o; };
  const parseJSON = (t) => {
    let s = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    try { return JSON.parse(s); } catch (e) {}
    const a = s.search(/[\[{]/), b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
    if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (e) {} }
    const o = new Error('AI 回的不是 JSON'); o.code = 'bad_json'; throw o;
  };
  async function ask(prompt, opts) {
    const images = [];
    for (const b of opts?.images || []) images.push({ type: b.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', b64: await b64(new Uint8Array(await b.arrayBuffer())) });
    return H.postMessage({ op: 'ai', prompt: String(prompt), images, tier: opts?.modelTier || 'quick' }).catch(e => { throw aiErr(e); });
  }
  const sample = async (prompt, opts) => ({ text: await ask(prompt, opts), truncated: false });
  sample.json = async (prompt, opts) => parseJSON(await ask(prompt + '\n\n（只回 JSON，不要加說明文字或 ``` 標記。）', opts));
  sample.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: 5, maxInputBytes: 2e7, mediaTypes: ['image/png', 'image/jpeg'] } });
  const ai = { get: () => call('aiGet'), set: (o) => call('aiSet', o), test: () => sample('回一個字：好').then(r => r.text) };

  window.claude = Object.freeze({ use: async (n) => n === 'desktop' ? desktop : n === 'sample' ? sample : null, mac: true, ai });

  // 頁面的錯誤也寫進外殼的紀錄，出問題時看得到
  const log = (lvl, a) => { try { H.postMessage({ op: 'log', lvl, msg: a.map(x => x instanceof Error ? x.stack || x.message : typeof x === 'object' ? (() => { try { return JSON.stringify(x); } catch (e) { return String(x); } })() : String(x)).join(' ').slice(0, 2000) }).catch(() => {}); } catch (e) {} };
  for (const k of ['warn', 'error']) { const o = console[k].bind(console); console[k] = (...a) => { log(k, a); o(...a); }; }
  window.addEventListener('error', e => log('error', [e.message + ' @' + e.lineno]));
  window.addEventListener('unhandledrejection', e => log('error', ['unhandled: ', e.reason]));
})();
