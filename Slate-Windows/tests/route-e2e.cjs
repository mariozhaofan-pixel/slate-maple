'use strict';
// Run after prepare:app. Exercise generated workflows, the renderer and the
// Responses serializer together. Only the desktop boundary and I/O are fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createAI } = require('../app/ai.cjs');

const source = file => fs.readFileSync(path.join(__dirname, '../app', file), 'utf8');
const library = source('library.js');
function section(start, end) {
  const i = library.indexOf(start), j = library.indexOf(end, i + 1);
  assert.ok(i >= 0 && j > i, 'Missing generated workflow: ' + start);
  return library.slice(i, j);
}
const noop = () => {};
const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' });
class FileReader {
  async readAsDataURL(blob) {
    this.result = 'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
    this.onload();
  }
}

test('automatic routing from generated Slate workflows to Responses, offline', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slate-route-'));
  t.after(() => fs.rmdirSync(dir));
  t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected network request'); });
  // The test runner isolates this file in its own process.
  process.env.OPENAI_API_KEY = 'synthetic-route-fixture';
  t.after(() => { delete process.env.OPENAI_API_KEY; });
  const calls = [], tasks = [], videoModels = [];
  const videoSource = {
    width: 640, height: 360, source_fps: 24, duration_seconds: 5, has_audio: false,
    read: async () => ({ frames: [{ timestamp_seconds: 0, image_url: 'data:image/jpeg;base64,AQID' }] })
  };
  let confidence = 0.92, denyLuna = false, rateLimit = false;
  const ai = createAI({ dir, safeStorage: {}, fetchImpl: async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(init.body);
    assert.equal(body.store, false);
    if (tasks.at(-1) === 'ai.video') {
      videoModels.push(body.model);
      assert.equal(body.tools[0].type, 'video_read');
      const output = videoModels.length === 1 ? [{
        type: 'video_read_call', execution: 'client', video_id: 'clip', call_id: 'read',
        start_seconds: 0, end_seconds: 1, modalities: ['frames'], frames: { fps: 1 },
        compression: 0.05, status: 'completed'
      }] : [{ type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] }];
      return Response.json({ status: 'completed', output });
    }
    const images = body.input[0].content.filter(c => c.type === 'input_image');
    for (const image of images) assert.match(image.image_url, /^data:image\/png;base64,/);
    calls.push([body.model, images.length]);
    if (rateLimit && body.model === luna) {
      return Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429 });
    }
    if (denyLuna && body.model === luna) {
      return Response.json({ error: { code: 'model_not_found' } }, { status: 404 });
    }
    const result = tasks.at(-1) === 'search' ? [0] : { conf: confidence, people: 0, matches: [] };
    return Response.json({ status: 'completed', output: [
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }
    ] });
  } });
  const window = { slateHost: { async request(method, prompt, options) {
    if (method === 'ai.video') {
      tasks.push(method);
      return { ok: true, value: await ai.video('synthetic clip', videoSource) };
    }
    assert.equal(method, 'ai.json');
    assert.equal(options.followup === true, options.task === 'review' && tasks.at(-1) === 'image');
    tasks.push(options.task);
    return { ok: true, value: await ai.json(prompt, structuredClone(options)) };
  } } };
  vm.runInNewContext(source('renderer.js'), { window, FileReader });
  const S = {
    sample: await window.claude.use('sample'), set: { ai: true, precise: false },
    items: [{ id: 'item', cat: 'scene', name: 'synthetic.png', chars: [], tags: [] }]
  };
  const ctx = vm.createContext({
    S, CAT: {}, projOf: noop, canSendItem: () => true,
    $: () => ({ classList: { add: noop, remove: noop }, value: '' }),
    render: noop, enterGrid: noop, toast: message => { throw Error(message); },
    castContext: () => ({ id: 'A', names: [], roster: [{ name: 'A' }], hint: '' }),
    baseOf: s => s, fixesText: () => '', projHelp: () => '', rosterText: () => '',
    matchChar: s => s, refsOf: () => ['ref'], confirmed: () => false, setSug: noop,
    refSheets: () => ({ blobs: [png], shown: new Set(['A']) }),
    bigBlob: () => png, thumbBlob: it => it.missing ? null : png,
    applyAI: (it, result) => { it.conf = result.conf; }, inferProj: noop
  });
  vm.runInContext([
    section('async function classify(', 'function allowedCats('),
    section('async function identify(', 'async function reidentify('),
    section('async function aiSearch(', '/* ---------- rescan')
  ].join('\n'), ctx);

  const luna = 'gpt-6-luna', terra = 'gpt-5.6-terra';
  function check(expected) {
    assert.deepEqual(tasks.splice(0), expected.map(row => row[0]));
    assert.deepEqual(calls.splice(0), expected.map(row => row.slice(1)));
  }
  await ctx.classify({ kind: 'image', name: 'synthetic.png' });
  check([['image', terra, 1]]);
  confidence = 0.25;
  await ctx.classify({ kind: 'image', name: 'uncertain.png' });
  check([['image', terra, 1], ['review', luna, 1]]);
  await ctx.classify({ kind: 'image', name: 'precise.png', precise: true });
  check([['review', luna, 1]]);
  await ctx.classify({ kind: 'video', name: 'synthetic.mp4' });
  check([['video', terra, 1]]);
  await ctx.classify({ kind: 'video', name: 'missing.mp4', missing: true });
  check([['text', terra, 0]]);
  await ctx.classify({ kind: 'audio', name: 'synthetic.wav' });
  check([['text', terra, 0]]);
  await ctx.identify({ kind: 'image', cat: 'char', name: 'compare.png' }, 5);
  check([['compare', luna, 2]]);
  ctx.refsOf = () => [];
  await ctx.identify({ kind: 'image', cat: 'char', name: 'no-reference.png' }, 5);
  check([]);
  await ctx.aiSearch('synthetic');
  check([['search', terra, 0]]);
  assert.equal(S.aiHits[0], 'item');

  await S.sample.json('No visual content', { task: 'review' });
  check([['review', terra, 0]]);
  await S.sample.json('No comparison images', { task: 'compare' });
  check([['compare', terra, 0]]);
  assert.deepEqual(await window.claude.ai.video('synthetic.mp4'), { ok: true });
  assert.deepEqual(tasks.splice(0), ['ai.video']);
  assert.deepEqual(videoModels, ['gpt-6.3-astra', 'gpt-6.3-astra']);

  // A rejected review must not re-send the same image to Terra.
  rateLimit = true;
  const limited = { kind: 'image', name: 'limited.png' };
  await ctx.classify(limited);
  check([['image', terra, 1], ['review', luna, 1]]);
  assert.equal(limited.conf, confidence);
  rateLimit = false;
  denyLuna = true;
  const denied = { kind: 'image', name: 'uncertain.png' };
  await ctx.classify(denied);
  check([['image', terra, 1], ['review', luna, 1]]);
  assert.equal(denied.conf, confidence);
  await ctx.classify({ kind: 'image', name: 'next.png' });
  assert.deepEqual(tasks.splice(0), ['image', 'review']);
  assert.deepEqual(calls.splice(0), [[terra, 1]]);
  await ctx.classify({ kind: 'image', name: 'precise-fallback.png', precise: true });
  check([['review', terra, 1]]);
  await ctx.classify({ kind: 'video', name: 'fallback.mp4' });
  check([['video', terra, 1]]);
});
