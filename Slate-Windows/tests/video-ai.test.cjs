'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createAI } = require('../app/ai.cjs');

process.env.OPENAI_API_KEY = 'offline-test-only';
function fixture(...outputs) {
  const requests = [];
  const ai = createAI({
    dir: path.join(__dirname, randomUUID()),
    fetchImpl: async (url, init) => {
      requests.push({ url, ...init, body: JSON.parse(init.body) });
      const output = outputs.shift();
      if (output instanceof Error) throw output;
      return output instanceof Response ? output : Response.json({ status: 'completed', output });
    },
  });
  return { ai, requests };
}

const metadata = { width: 1280, height: 720, source_fps: 30, duration_seconds: 13, has_audio: false };
const frame = { timestamp_seconds: 0, image_url: 'data:image/jpeg;base64,AQID' };
const source = { ...metadata, path: 'private.mov', read: async () => ({ frames: [frame] }) };
const meta = { type: 'video_metadata_call', call_id: 'meta', execution: 'client', video_id: 'clip' };
const read = { ...meta, type: 'video_read_call', call_id: 'read', start_seconds: 0, end_seconds: 1,
  modalities: ['frames', 'audio'], frames: { fps: 1 }, compression: 0.05, status: 'completed' };
const answer = [{ type: 'message', content: [{ type: 'output_text', text: '{"scene":"city"}' }] }];

test('authorization gates every POST, metadata, frame replay and final delivery', async () => {
  for (let revoke = 1; revoke <= 7; revoke++) {
    const { ai, requests } = fixture([meta], [read], answer);
    let checks = 0, reads = 0;
    const denied = new Error('revoked');
    await assert.rejects(ai.video('看', { ...source,
      async authorize() { if (++checks === revoke) throw denied; },
      async read() { reads++; return source.read(); },
    }), error => error === denied);
    assert.equal(checks, revoke);
    assert.equal(requests.length, Math.floor(revoke / 2));
    assert.equal(reads, Number(revoke > 4));
  }
});

test('cancelled or unfinished responses, messages and tools cannot supply valid JSON', async () => {
  for (const status of ['cancelled', 'in_progress', 'incomplete', null, '']) {
    for (const outputs of [
      [[read], Response.json({ status, output: answer })],
      [[read], [{ ...answer[0], status }]],
      [[{ ...read, status }], answer],
      [[{ ...meta, status }, read], answer],
    ]) {
      await assert.rejects(fixture(...outputs).ai.video('看', source), { code: 'bad_json' });
    }
  }
});

test('client-only stateless replay preserves outputs in order and sends only frame data', async () => {
  const reasoning = { type: 'reasoning', encrypted_content: 'opaque' };
  const { ai, requests } = fixture([reasoning, meta], [read], answer);
  let decoded;
  const result = await ai.video('描述', { ...source, read: async call => {
    decoded = call;
    return { frames: [{ ...frame, path: source.path }], audio: 'private.wav' };
  } });
  assert.deepEqual(decoded.modalities, ['frames']);
  assert.deepEqual(result, { scene: 'city' });
  assert.equal(requests.length, 3);
  for (const { url, body, method, redirect, headers } of requests) {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(method, 'POST');
    assert.equal(redirect, 'error');
    assert.equal(headers.Authorization, 'Bearer offline-test-only');
    assert.equal(body.model, 'gpt-6.3-astra');
    assert.equal(body.store, false);
    assert.deepEqual(body.include, ['reasoning.encrypted_content']);
    assert.deepEqual(body.tools, [{ type: 'video_read', execution: 'client' }]);
    assert.doesNotMatch(JSON.stringify(body), /private\.|previous_response_id|offline-test-only/);
  }
  const initial = requests[0].body.input;
  assert.deepEqual(initial[0].content[0], { type: 'input_video_reference', execution: 'client', video_id: 'clip' });
  assert.deepEqual(requests[1].body.input, [...initial, reasoning, meta,
    { type: 'video_metadata_call_output', call_id: 'meta', execution: 'client', output: metadata }]);
  assert.deepEqual(requests[2].body.input, [...requests[1].body.input, read,
    { type: 'video_read_call_output', execution: 'client', call_id: 'read', status: 'completed', output: { frames: [frame] } }]);
});

test('no blind answers, invalid references, duplicate calls or unsafe decoder data', async () => {
  for (const outputs of [[answer], [[meta], answer], [[{ ...read, end_seconds: 13 }], answer],
    [[{ ...read, modalities: ['audio'] }], answer], [[{ ...read, start_seconds: -1 }], answer]]) {
    await assert.rejects(fixture(...outputs).ai.video('看', source), { code: 'video_unread' });
  }
  for (const calls of [[read, read], [{ ...read, video_id: 'other' }], [{ ...read, execution: 'server' }]]) {
    await assert.rejects(fixture(calls).ai.video('看', source), { code: 'bad_json' });
  }
  for (const frames of [[], [frame, frame], [{ ...frame, timestamp_seconds: 1 }], [{ ...frame, image_url: 'file:///private.mov' }]]) {
    const { ai, requests } = fixture([read], answer);
    await assert.rejects(ai.video('看', { ...source, read: async () => ({ frames }) }), { code: 'video_decode' });
    assert.equal(requests.length, 1);
  }
});

test('four POST ceiling and 12 / 24 frame ceilings', async () => {
  const calls = Array.from({ length: 4 }, (_, i) => [{ ...read, call_id: String(i) }]);
  const loop = fixture(...calls, answer);
  await assert.rejects(loop.ai.video('看', source), { code: 'video_limit' });
  assert.equal(loop.requests.length, 4);
  const full = calls.map(([c]) => ({ ...c, end_seconds: 12 }));
  let reads = 0;
  const batch = { ...source, read: async () => {
    reads++;
    return { frames: Array.from({ length: 12 }, (_, timestamp_seconds) => ({ ...frame, timestamp_seconds })) };
  } };
  await fixture(full.slice(0, 2), answer).ai.video('看', batch);
  assert.equal(reads, 2);
  await assert.rejects(fixture(full, answer).ai.video('看', batch), { code: 'video_limit' });
  assert.equal(reads, 4);
  await assert.rejects(fixture([{ ...read, end_seconds: 13 }], answer).ai.video('看', batch), { code: 'video_unread' });
  assert.equal(reads, 4);
});

test('failures are sanitized without rerouting or retrying', async () => {
  for (const [output, code] of [
    [new Error('private.mov'), 'offline'],
    [Response.json({ error: { code: 'model_access_denied' } }, { status: 403 }), 'bad_model'],
    [Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 }), 'no_credit'],
    [[{ type: 'message', content: [{ type: 'refusal' }] }], 'refused'],
    [[read], 'video_decode'],
  ]) {
    const { ai, requests } = fixture(output, answer);
    await assert.rejects(ai.video('看', { ...source, read: async () => { throw new Error('private.mov'); } }),
      { code, message: code });
    assert.equal(requests.length, 1);
  }
});
