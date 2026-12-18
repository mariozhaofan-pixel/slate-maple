'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function harness(reply = () => ({ ok: true })) {
  const events = {}, calls = [], window = {
    addEventListener(name, fn) { events[name] = fn; }
  };
  class HTMLInputElement {}
  class FileReader {
    async readAsDataURL(blob) {
      this.result = 'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
      this.onload();
    }
  }
  const electron = {
    webUtils: { getPathForFile: f => f.mockPath || '' },
    contextBridge: { exposeInMainWorld: (key, value) => { window[key] = value; } },
    ipcRenderer: {
      on(name, fn) { events[name] = fn; },
      send(name) { calls.push(name); },
      async invoke(channel, method, ...args) {
        assert.equal(channel, 'slate');
        calls.push([method, ...structuredClone(args)]);
        return reply(method, ...args);
      }
    }
  };
  const src = file => fs.readFileSync(path.join(__dirname, '../app', file), 'utf8');
  vm.runInNewContext(src('preload.cjs'), { window, HTMLInputElement, require(name) {
    assert.equal(name, 'electron');
    return electron;
  } });
  vm.runInNewContext(src('renderer.js'), { window, FileReader });
  return { window, calls, events, HTMLInputElement };
}

test('Video bridge forwards only the original path and prompt and returns JSON', async () => {
  const result = { summary: 'ok' };
  const { window, calls } = harness(() => ({ok:true,value:result}));
  assert.deepEqual(await window.claude.ai.video('C:/clip.mp4','描述'),result);
  assert.deepEqual(calls,[['ai.video','C:/clip.mp4','描述']]);
});

test('Only trusted drop and file selection grant real paths before copying', async () => {
  const { window, calls, events, HTMLInputElement } = harness();
  const desktop = await window.claude.use('desktop');
  const file = { mockPath: 'D:\\素材 #\\a.mov' };
  const drop = { type: 'drop', dataTransfer: { files: [file, file, {}] } };
  events.drop(drop);
  assert.equal((await window.slateHost.request('grantDrop', ['C:/'])).error.code, 'EACCES');
  assert.equal(calls.length, 0);
  events.drop({ ...drop, isTrusted: true });
  events.change({ isTrusted: true, target: Object.assign(new HTMLInputElement(), {
    type: 'file', files: [{ mockPath: 'C:\\a.mp4' }]
  }) });
  await desktop.fs.copyFile(window.slate.pathForFile(file), 'D:/out.mov');
  assert.deepEqual(calls, [
    ['grantDrop', ['D:/素材 #/a.mov']], ['grantDrop', ['C:/a.mp4']],
    ['fs.copyFile', 'D:/素材 #/a.mov', 'D:/out.mov']
  ]);
  assert.equal(window.slate.mediaURL('D:/# ?'), 'slate-media://local/D%3A%2F%23%20%3F');
});

test('IPC preserves AI errors, file errors and image types', async () => {
  const { window, calls } = harness(name => name === 'ai.json' ? { ok: true, value: [3, 1] } :
    { ok: false, error: name === 'ai.test' ? { code: 'offline', message: 'Failed' } : { message: 'EXDEV: cross-volume' } });
  const sample = await window.claude.use('sample');
  const desktop = await window.claude.use('desktop');
  await assert.rejects(window.claude.ai.test(), { code: 'offline' });
  await assert.rejects(desktop.fs.rename('a', 'b'), { code: 'EXDEV' });
  const images = [new Blob(['abc'], { type: 'image/jpeg' })];
  assert.deepEqual(await sample.json('图', { images }), [3, 1]);
  assert.deepEqual(calls.at(-1), ['ai.json', '图', { images: [{ type: 'image/jpeg', b64: 'YWJj' }], task: 'image' }]);
  await assert.rejects(sample.json('too many', { images: Array(6).fill(images[0]) }), { code: 'bad_image' });
});

test('AI bridge forwards allowed tasks without model overrides or credentials', async () => {
  const config = { model: 'auto', modelOpenai: 'auto', hasKey: { openai: true } };
  const result = { ok: true, message: '模型可用' };
  const { window, calls } = harness(name => ({
    ok: true, value: name === 'ai.get' ? config : name === 'ai.test' ? result : []
  }));
  assert.deepEqual(await window.claude.ai.get(), config);
  assert.deepEqual(await window.claude.ai.test(), result);
  const sample = await window.claude.use('sample');
  for (const task of ['image', 'text', 'search', 'video', 'review', 'compare']) {
    const visual = !['text', 'search'].includes(task);
    const images = visual ? [new Blob(['abc'], { type: 'image/jpeg' })] : [];
    await sample.json('分类', { task, images, model: 'override', modelTier: 'default', apiKey: 'dummy' });
    assert.deepEqual(calls.at(-1), ['ai.json', '分类', {
      task, images: visual ? [{ type: 'image/jpeg', b64: 'YWJj' }] : []
    }]);
  }
  for (const task of ['review', 'image', 'video', 'compare', 'text', 'search', 'invalid']) {
    for (const followup of [true, false, 1, 'true', undefined]) {
      await sample.json('复核', { task, followup });
      const expected = { task: task === 'invalid' ? 'text' : task, images: [] };
      if (task === 'review' && followup === true) expected.followup = true;
      assert.deepEqual(calls.at(-1), ['ai.json', '复核', expected]);
    }
  }
  for (const task of [undefined, 'unknown', null, ['video']]) {
    await sample.json('文本', { task });
    assert.deepEqual(calls.at(-1), ['ai.json', '文本', { task: 'text', images: [] }]);
  }
});

test('Process streams, menu callbacks, and close acknowledgement are ordered', async () => {
  const { window, calls, events } = harness(name => ({ ok: true, value: name === 'Menu.popup' ? 2 :
    { code: 0, out: 'output', err: 'warning' } }));
  const desktop = await window.claude.use('desktop');
  const observed = [];
  const proc = desktop.childProcess.spawn('/usr/bin/sips', ['图']);
  proc.stdout.on('data', text => observed.push(text));
  proc.stderr.on('data', text => observed.push(text));
  proc.on('exit', code => observed.push('exit ' + code));
  await new Promise(resolve => proc.on('close', resolve));
  await desktop.Menu.popup([{ label: 'first', click() { observed.push('wrong'); } }, '-',
    { label: 'third', click() { observed.push('third'); } }]);
  assert.deepEqual(observed, ['output', 'warning', 'exit 0', 'third']);
  window.slate.onBeforeClose(async () => { await Promise.resolve(); calls.push('saved'); });
  await events['slate-close']();
  assert.deepEqual(calls.slice(-2), ['saved', 'slate-closed']);
});

test('Failed save never acknowledges a successful close, and a retry can succeed', async () => {
  const { window, calls, events } = harness();
  let attempts = 0;
  window.slate.onBeforeClose(async () => {
    if (++attempts === 1) throw new Error('save failed');
  });
  await events['slate-close']();
  assert.deepEqual(calls, ['slate-close-failed']);
  await events['slate-close']();
  assert.deepEqual(calls, ['slate-close-failed', 'slate-closed']);
});
