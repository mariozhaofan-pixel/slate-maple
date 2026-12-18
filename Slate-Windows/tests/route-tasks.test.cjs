'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const route = require('../tools/route-tasks.cjs');

let html = fs.readFileSync(path.join(__dirname, '../original/Slate-原始碼/index.html'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
for (const name of ['workflow', 'ui', 'offline-guard', 'link-sync', 'link-rules',
  'virtual-library', 'sources-ui', 'cast-search', 'cast-context']) {
  html = require('../tools/' + name + '.cjs')(html);
}
const source = route(html);
const code = source.slice(source.indexOf('async function classify(it){'), source.indexOf('function allowedCats(kind)'));

test('all four send sites have a task, and missing anchors fail the build', () => {
  assert.equal(source.match(/S\.sample\.json\(/g).length, 4);
  assert.match(source, /images:\[\.\.\.sh\.blobs,target\],task:'compare'/);
  assert.match(source, /lines\}`,\{task:'search'/);
  assert.throws(() => route(source), /routing target changed/);
});

async function classify(kind, { thumb = true, precise = false, conf = 0.9, fail = false, review } = {}) {
  const calls = [];
  const ctx = {
    S: { set: {}, sample: {
      limits: async () => ({ images: { maxCount: 4 } }),
      json: async (_, opts) => {
        calls.push(opts);
        if (fail && opts.followup) throw Error('review unavailable');
        if (opts.followup && review !== undefined) return review;
        return { conf, result: calls.length };
      }
    } },
    thumbBlob: async () => thumb ? 'thumbnail' : null,
    castContext: () => ({}), projHelp: String, baseOf: String, fixesText: String,
    rosterText: String, confirmed: () => true, inferProj() {},
    applyAI: (it, data) => { it.result = data.result; }
  };
  vm.runInNewContext(code, ctx);
  const item = { kind, precise, name: 'sample' };
  await ctx.classify(item);
  return { tasks: calls.map(c => c.task), calls, item };
}

test('invalid review payloads cannot replace the initial labels', async () => {
  const valid = { cat: 'scene', desc: '雪地上的房子', label: '雪地木屋', tags: ['白天', '雪地', '木屋'], conf: 0.85, result: 2 };
  for (const review of [[], {}, null, 'scene', { ...valid, cat: 'clip' }, { ...valid, tags: [] },
    { ...valid, desc: ' ' }, { ...valid, label: null }, { ...valid, conf: 8 }]) {
    const result = await classify('image', { conf: 0.59, review });
    assert.equal(result.item.result, 1);
    assert.deepEqual(result.tasks, ['image', 'review']);
  }
  assert.equal((await classify('image', { conf: 0.59, review: valid })).item.result, 2);
  assert.deepEqual((await classify('image', { conf: 0.60, review: valid })).tasks, ['image']);
});

test('only uncertain ordinary images need a follow-up, preserving the first result on failure', async () => {
  assert.deepEqual((await classify('image')).tasks, ['image']);
  const result = await classify('image', { conf: 0.2, fail: true });
  assert.deepEqual(result.tasks, ['image', 'review']);
  assert.equal(result.calls[1].followup, true);
  assert.equal(result.item.result, 1);
  const precise = await classify('image', { precise: true, conf: 0.2 });
  assert.deepEqual(precise.tasks, ['review']);
  assert.equal(precise.calls[0].followup, undefined);
});

test('video is a single thumbnail request, absent images and audio use text only', async () => {
  const video = await classify('video', { conf: 0.2 });
  assert.deepEqual(video.tasks, ['video']);
  assert.deepEqual([...video.calls[0].images], ['thumbnail']);
  for (const kind of ['video', 'image', 'audio']) {
    const result = await classify(kind, { thumb: false });
    assert.deepEqual(result.tasks, ['text']);
    assert.equal(result.calls[0].images, undefined);
  }
});
