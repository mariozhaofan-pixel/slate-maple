'use strict';

// Launch the actual Electron app against an isolated, disposable library.
// Run with node tests/smoke.cjs after npm run prepare:app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require('playwright-core');
const { createHash } = require('node:crypto');
const digest = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const cwd = path.resolve(__dirname, '..');
const main = path.join(cwd, 'app', 'main.cjs');
assert.match(fs.readFileSync(main, 'utf8'), /SLATE_TEST_HOME/, 'An isolated development launcher is required');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'SlateTest-'));
const library = path.join(home, 'Videos', '导演素材库');
const cache = path.join(library, '.director');
const input = path.join(home, '样例 & 100%');
const errors = [];
let app, page;

function synthetic(name, source, ...args) {
  const file = path.join(input, name);
  const ffmpeg = path.join(cwd, 'build', 'media', 'ffmpeg.exe');
  execFileSync(ffmpeg, ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', source, ...args, file],
    { windowsHide: true, timeout: 20000 });
  return file;
}

async function launch() {
  const env = { ...process.env, SLATE_TEST_HOME: home, OPENAI_API_KEY: '' };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    args: ['.', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'], cwd, timeout: 25000,
    env
  });
  page = await app.firstWindow({ timeout: 16000 });
  await page.context().route(/^https?:/,route=>route.abort());
  page.setDefaultTimeout(10000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('requestfailed', req => {
    if (req.url().startsWith('slate-media:')) console.log('media request:', req.failure()?.errorText);
  });
  assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))).toLowerCase(),
    path.join(home, 'UserData').toLowerCase());
  await page.waitForLoadState('domcontentloaded');
  assert.equal(await page.evaluate(async () => (await window.claude.use('desktop')).os.homedir()),
    home.replaceAll('\\', '/'));
  assert.equal(await page.evaluate(() => window.slate.defaultLibrary()), library.replaceAll('\\', '/'));
}

async function closeWindow() {
  const closed = app.waitForEvent('close', { timeout: 16000 });
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  await closed;
  app = page = null;
}

async function readIndex() {
  let items = [];
  for (let n = 0; n < 100; n++) {
    try { items = JSON.parse(fs.readFileSync(path.join(cache, 'index.json'), 'utf8')).items; }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (items.length === 3 && items.every(i => i.st === 'rule')) return items;
    await delay(250);
  }
  throw Error('Indexes did not settle: ' + JSON.stringify(items.map(i => [i.name, i.kind, i.st, i.err])));
}

async function preview(kind) {
  await page.locator('#grid .card[data-kind="' + kind + '"]').click();
  const selector = '#pv ' + (kind === 'image' ? 'img' : kind);
  await page.locator(selector).waitFor();
  if (kind === 'image') {
    await page.waitForFunction(s => document.querySelector(s)?.naturalWidth === 480, selector);
  } else {
    await page.waitForFunction(s => {
      const el = document.querySelector(s);
      return el?.error || el?.readyState >= 1;
    }, selector);
    const result = await page.locator(selector).evaluate(async el => {
      if (el.error) return { error: el.error.message };
      el.muted = true;
      el.pause();
      el.currentTime = 1.2;
      await Promise.race([
        new Promise(resolve => el.addEventListener('seeked', resolve, { once: true })),
        new Promise(resolve => setTimeout(resolve, 2500))
      ]);
      const seekTime = el.currentTime;
      await el.play();
      await new Promise(resolve => setTimeout(resolve, 400));
      el.pause();
      return { duration: el.duration, seekTime, playedTo: el.currentTime, src: el.src.split(':')[0] };
    });
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.src, 'slate-media');
    assert.ok(Math.abs(result.duration - 3) < .15, JSON.stringify(result));
    assert.ok(Math.abs(result.seekTime - 1.2) < .12 && result.playedTo > 1.25, JSON.stringify(result));
    console.log(kind, result);
  }
  await page.keyboard.press('Escape');
  await page.locator('#drawer.open').waitFor({ state: 'detached' });
}

async function run() {
  fs.mkdirSync(input);
  const files = [
    synthetic('灯光 #1.png', 'color=c=orange:s=480x320', '-frames:v', '1'),
    synthetic('运动 01.mp4', 'testsrc2=size=320x180:rate=24:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'),
    synthetic('对白 02.wav', 'sine=frequency=420:duration=3')
  ];
  const originals = files.map(digest);
  await launch();
  await page.locator('#home-ai').click();
  assert.equal(await page.locator('[data-ai=model]').count(), 0);
  const routes = page.locator('#aiw .oa-routes');
  assert.equal(await routes.isVisible(), true);
  assert.deepEqual(await routes.locator('dt').allTextContents(), ['GPT-5.6 Terra', 'GPT-6 Luna', 'GPT-6.3 Astra']);
  assert.match(await routes.innerText(), /自动分配/);
  assert.match(await routes.locator('dd').nth(0).innerText(), /基础分类、标签、文字、AI 搜索和普通视频缩略图（单帧）/);
  assert.match(await routes.locator('dd').nth(1).innerText(), /精细识别、疑难图片复核和角色比对/);
  assert.match(await page.locator('#aiw').innerText(), /仅在确认缺少 Luna 权限时回退到 GPT-5.6 Terra。缺少 Terra 权限时，基础任务不会自动升级模型。/);
  assert.match(await page.locator('label:has([data-k=precise])').innerText(), /开启后图片直接用 Luna 精细识别。默认用 Terra 初分/);
  assert.match(await routes.locator('dd').nth(2).innerText(), /仅在单条视频中点击「分析视频内容」时使用/);
  assert.match(await page.locator('#aiw').innerText(), /普通视频识别只看缩略图。.*最多提取 24 帧发给 OpenAI，不上传原片或声音。/);
  assert.equal(await page.locator('[data-ai=key]').inputValue(), '');
  assert.equal(await page.locator('[data-k=ai]').isChecked(), false);
  await page.locator('#modal [data-m=ok]').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#home-files').click();
  await (await chooser).setFiles(files);
  const items = await readIndex();
  for (const item of items) {
    const src = files.find(p => path.basename(p) === item.name);
    assert.ok(src && fs.existsSync(src), 'source was moved or omitted');
    assert.equal(path.resolve(item.sourcePath),src);
    assert.equal(digest(src),originals[files.indexOf(src)]);
    assert.equal(fs.existsSync(path.join(library,item.rel)),false);
    if (item.kind !== 'audio') {
      const png = fs.readFileSync(path.join(cache, 'thumbs', item.id + '.png'));
      assert.equal(png.readUInt32BE(), 0x89504e47);
      assert.ok(item.thumb && item.w > 0 && item.h > 0);
    }
    if (item.kind !== 'image') assert.ok(Math.abs(item.dur - 3) < .15);
  }
  console.log('AI controls, import, originals, thumbnails, metadata verified');
  await page.locator('#navlist [data-v=recent]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('#grid .card img')].filter(el => el.naturalWidth).length === 2);
  for (const kind of ['image', 'video', 'audio']) await preview(kind);
  await closeWindow();
  await launch();
  await page.locator('#navlist [data-v=recent]').click();
  await page.waitForFunction(() => document.querySelectorAll('#grid .card').length === 3);
  assert.deepEqual((await readIndex()).map(x => x.id).sort(), items.map(x => x.id).sort());
  for (const kind of ['image','video','audio']) await preview(kind);
  await page.locator('#q').fill('对白');
  await page.waitForFunction(() => document.querySelectorAll('#grid .card').length === 1 &&
    document.querySelector('#grid .card').dataset.kind === 'audio');
  await closeWindow();
  assert.deepEqual(files.map(digest),originals);
  assert.deepEqual(fs.readdirSync(library).filter(n=>n!=='.director'),[]);
  assert.deepEqual(errors, []);
  console.log('PASS: previews, restart, persisted index and local search');
}

run().catch(async err => {
  console.error(err.message, errors);
  if (page && !page.isClosed()) {
    console.error(await page.locator('body').innerText({ timeout: 1200 }).then(s => s.slice(-800)).catch(() => 'no DOM'));
  }
  console.error(err.stack?.split('\n').filter(x => x.includes('smoke.cjs')).join('\n'));
  process.exitCode = 1;
}).finally(async () => {
  if (app) await app.close().catch(() => {});
  if (fs.realpathSync(home) === home && path.dirname(home) === path.resolve(os.tmpdir()) && /^SlateTest-[a-zA-Z0-9]{6}$/.test(path.basename(home))) {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
  }
});
