'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAI } = require('../app/ai.cjs');

// Each test runs entirely offline, even on systems with a configured key.
delete process.env.OPENAI_API_KEY;
const FAKE = 'example-unit-test-key';
const vault = {
  async isAsyncEncryptionAvailable() { return true; },
  async encryptStringAsync(value) { return Buffer.from(value).reverse(); },
  async decryptStringAsync(bytes) { return { result: Buffer.from(bytes).reverse().toString() }; },
};
const reply = (body, status = 200) => Response.json(body, { status });
const output = text => reply({ status: 'completed', output: [
  { type: 'reasoning', summary: [] },
  { type: 'message', content: [{ type: 'output_text', text }] },
] });
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slate-ai-test-'));
  t.after(async () => {
    delete process.env.OPENAI_API_KEY;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const calls = [];
  const create = (handler = () => reply({ data: [{ id: 'gpt-5.6-terra' }, { id: 'gpt-6-luna' }] }), safeStorage = vault) =>
    createAI({ dir, safeStorage, fetchImpl: async (url, init) => {
      calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
      return handler();
    } });
  return { dir, calls, create, ai: create() };
}
const isCode = code => error => error.code === code && error.message === code;

test('default model, encrypted persistence, blank key preservation and removal', async t => {
  const { ai, dir, create, calls } = await fixture(t);
  assert.equal((await ai.get()).model, 'auto');
  await assert.rejects(ai.test(), isCode('no_key'));
  assert.equal(calls.length, 0);
  const saved = await ai.set({ key: FAKE, provider: 'elsewhere', base: 'https://example.org' });
  assert.equal(saved.hasKey.openai, true);
  assert.equal(saved.keySource, 'stored');
  assert.equal(saved.provider, 'openai');
  assert.equal(JSON.stringify(saved).includes(FAKE), false);
  assert.equal((await fs.readFile(path.join(dir, 'openai.json'), 'utf8')).includes(FAKE), false);
  assert.deepEqual(await create().get(), saved);
  await ai.set({ key: '  ' });
  assert.match((await create().test()).message, /Luna/);
  assert.equal(calls[0].headers.Authorization, 'Bearer ' + FAKE);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/models');
  assert.equal(calls[0].redirect, 'error');
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].body, undefined);
  await ai.set({ clearKey: true });
  assert.equal((await create().get()).hasKey.openai, false);
  await assert.rejects(ai.test(), isCode('no_key'));
});

test('environment fallback is disabled upon clear, storage failure never falls back to plaintext', async t => {
  const { ai, create, calls } = await fixture(t);
  process.env.OPENAI_API_KEY = 'test-env-only';
  assert.equal((await ai.get()).keySource, 'environment');
  await ai.test();
  assert.equal(calls[0].headers.Authorization, 'Bearer test-env-only');
  await ai.set({ clearKey: true });
  await assert.rejects(create().test(), isCode('no_key'));
  const locked = create(undefined, { isAsyncEncryptionAvailable: async () => false });
  await assert.rejects(locked.set({ key: FAKE }), isCode('storage_error'));
  assert.equal((await ai.get()).keySource, 'none');
  await ai.set({ key: FAKE });
  await assert.rejects(locked.test(), isCode('storage_error'));
  assert.equal(calls.length, 1);
});

test('multimodal classification, array search, and model choice', async t => {
  const { ai, create, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  const images = [{ type: 'image/png', b64: 'AQIDBA==' }, { type: 'image/jpeg', b64: 'Ag==' }];
  const classifier = create(() => output('说明\n{"角色":"小红"}'));
  assert.deepEqual(await classifier.json('角色识别', { images, modelTier: 'default' }), { 角色: '小红' });
  const { body } = calls[0];
  assert.equal(body.reasoning.effort, 'none');
  assert.equal(body.store, false);
  assert.deepEqual(body.input[0].content, [
    { type: 'input_text', text: '角色识别' },
    { type: 'input_image', image_url: 'data:image/png;base64,AQIDBA==' },
    { type: 'input_image', image_url: 'data:image/jpeg;base64,Ag==' },
  ]);
  const search = create(() => output('[12,3]'));
  assert.deepEqual(await search.json('搜索'), [12, 3]);
  await Promise.all([ai.set({ model: 'custom-model' }), ai.set({ key: FAKE })]);
  await search.json('搜索');
  assert.equal(calls[2].body.model, 'gpt-5.6-terra');
  assert.equal(calls[2].body.reasoning.effort, 'none');
});

test('invalid input is blocked before sending', async t => {
  const { ai, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  await assert.rejects(ai.set({ key: 'test\ninvalid' }), isCode('bad_key'));
  assert.equal((await ai.set({ model: 'sk-test' })).model, 'auto');
  await assert.rejects(ai.json('字'.repeat(100000)), isCode('bad_input'));
  for (const images of [
    Array(6).fill({ type: 'image/png', b64: 'AAAA' }),
    [{ type: 'text/plain', b64: 'AAAA' }],
    [{ type: 'image/jpeg', b64: '???=' }],
  ]) await assert.rejects(ai.json('分类', { images }), isCode('bad_input'));
  assert.equal(calls.length, 0);
});

test('provider, refusal, transport and malformed output map to sanitized codes', async t => {
  const { ai, create } = await fixture(t);
  await ai.set({ key: FAKE });
  for (const [status, code, mapped] of [
    [401, 'invalid_api_key', 'bad_key'], [404, 'model_not_found', 'bad_model'],
    [429, 'insufficient_quota', 'no_credit'], [429, 'rate_limit_exceeded', 'rate_limited'],
    [503, 'server_error', 'offline'], [400, 'content_policy_violation', 'refused'],
  ]) {
    const provider = create(() => reply({ error: { code, message: FAKE } }, status));
    await assert.rejects(provider.test(), isCode(mapped));
  }
  await assert.rejects(create(() => { throw new Error(FAKE); }).test(), isCode('offline'));
  await assert.rejects(create(() => output('error')).json('搜索'), isCode('bad_json'));
  await assert.rejects(create(() => reply({ status: 'incomplete' })).test(), isCode('bad_json'));
  await assert.rejects(create(() => reply({ output: [
    { type: 'message', content: [{ type: 'refusal', refusal: FAKE }] },
  ] })).json('分类'), isCode('refused'));
});

const images = [{ type: 'image/png', b64: 'AAAA' }];
const terra = 'gpt-5.6-terra', luna = 'gpt-6-luna';
test('automatic routes ignore legacy model, modelTier and custom overrides', async t => {
  const { dir, ai, create, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  const file = path.join(dir, 'openai.json');
  const old = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...old, model: 'gpt-6.3-astra' }));
  const client = create(() => output('{}'));
  for (const task of ['image', 'text', 'search', 'unknown', 'compare', 'video', 'review']) {
    await client.json('分类', { images, task, model: 'custom', modelTier: 'default' });
    const call = calls.at(-1);
    const advanced = ['compare', 'review'].includes(task);
    assert.equal(call.url, 'https://api.openai.com/v1/responses');
    assert.equal(call.body.model, advanced ? luna : terra);
    assert.equal(call.body.reasoning.effort, advanced ? 'low' : 'none');
    assert.ok(call.body.max_output_tokens <= 2048);
    await client.json('无画面', { task });
    assert.equal(calls.at(-1).body.model, terra);
  }
});
test('catalog checks availability and avoids unnecessary duplicate reviews', async t => {
  const { ai, create, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  const client = create(() => calls.length === 1 ? reply({ data: [{ id: terra }] }) : output('{}'));
  assert.match((await client.test()).message, /未找到 Luna/);
  assert.equal(await client.json('复核', { task: 'review', images, followup: true }), null);
  await client.json('视频', { task: 'video', images });
  assert.deepEqual(calls.map(c => c.body?.model), [undefined, terra]);
  await assert.rejects(create(() => reply({ data: [{ id: luna }] })).test(), isCode('bad_model'));
});
test('restricted catalog triggers one short text-only check', async t => {
  const { ai, create, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  const client = create(() => calls.length === 1 ? reply({}, 403) : output('好'));
  assert.match((await client.test()).message, /文字测试通过/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.model, terra);
  assert.deepEqual(calls[1].body.input[0].content.map(c => c.type), ['input_text']);
});
test('catalog reports Astra without inference and video uses the saved key', async t => {
  const { ai, create, calls } = await fixture(t);
  const source = { width: 160, height: 90, duration_seconds: 1, source_fps: 25, has_audio: false,
    read: async () => ({ frames: [{ timestamp_seconds: 0, image_url: 'data:image/jpeg;base64,AAAA' }] }) };
  await assert.rejects(ai.video('看', source), isCode('no_key'));
  await ai.set({ key: FAKE });
  assert.match((await ai.test()).message, /未找到 Astra/);
  const client = create(() => {
    const { method, body } = calls.at(-1);
    if (method === 'GET') return reply({ data: [{ id: terra }, { id: luna }, { id: 'gpt-6.3-astra' }] });
    if (body.input.length > 1) return output('{"ok":true}');
    return reply({ output: [{ type: 'video_read_call', call_id: 'read', execution: 'client',
      video_id: body.input[0].content[0].video_id, start_seconds: 0, end_seconds: 1,
      modalities: ['frames'], frames: { fps: 1 } }] });
  });
  assert.match((await client.test()).message, /已列出 Astra/);
  assert.deepEqual(await client.video('看', source), { ok: true });
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'POST', 'POST']);
  assert.ok(calls.slice(2).every(c => c.body.model === 'gpt-6.3-astra'));
  assert.ok(calls.every(c => c.headers.Authorization === 'Bearer ' + FAKE));
});
test('explicit Luna denial falls back once, except on followup', async t => {
  const { ai, create, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  const client = create(() => calls.at(-1).body.model === luna ?
    reply({ error: { code: 'model_not_found' } }, 404) : output('{}'));
  await client.json('比对', { task: 'compare', images });
  await client.json('视频', { task: 'video', images });
  assert.deepEqual(calls.map(c => c.body.model), [luna, terra, terra]);
  const review = create(() => reply({ error: { code: 'model_access_denied' } }, 403));
  assert.equal(await review.json('复核', { images, task: 'review', followup: true }), null);
  assert.equal(calls.length, 4);
});
test('provider and network errors never silently repeat requests', async t => {
  const { ai, create, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  for (const status of [401, 403, 404, 429, 500, 0]) {
    const before = calls.length;
    const client = create(() => {
      if (!status) throw new Error(FAKE);
      return reply({ error: { code: 'unspecified' } }, status);
    });
    await assert.rejects(client.json('精细复核', { task: 'review', images }));
    assert.equal(calls.length, before + 1);
  }
});

test('Terra model rejection never upgrades to a more expensive model', async t => {
  const { ai, create, calls } = await fixture(t);
  await ai.set({ key: FAKE });
  const client = create(() => reply({ error: { code: 'model_access_denied' } }, 403));
  for (const task of ['image', 'video', 'search', 'text']) {
    await assert.rejects(client.json('素材', { task, images }), isCode('bad_model'));
  }
  assert.deepEqual(calls.map(c => c.body.model), Array(4).fill(terra));
});
