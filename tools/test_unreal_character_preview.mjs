// Exercises image and video playback on the standalone Unreal gallery.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { UNREAL_CHARACTER_RENDERS, UNREAL_PREVIEW_PATH, unrealRenderUrl } from '../src/unreal/characterPreview.js';
import { runnerNetwork } from './runner_network.mjs';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'unreal-character-preview');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], failedResponses = [], layouts = [];
const runner = runnerNetwork('unreal-character-preview');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'Standalone studio captures and video playback in desktop Chromium with phone viewport emulation.' };
const study = UNREAL_CHARACTER_RENDERS.find(({ id }) => id === 'forearm-study');
let browser, server, page;

async function staticSite() {
  await stat(resolve(root, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
      const body = await readFile(file);
      const headers = { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
        if (start > end) { response.writeHead(416, { 'Content-Range': `bytes */${body.length}` }); response.end(); return; }
        response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${body.length}`, 'Content-Length': end - start + 1 });
        response.end(body.subarray(start, end + 1));
        return;
      }
      response.writeHead(200, { ...headers, 'Content-Length': body.length });
      response.end(body);
    } catch { response.writeHead(404); response.end('Not found'); }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  runner.serving(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function open(options) {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
  await context.addInitScript(() => {
    window.__progressWrites = [];
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key.startsWith('jiuquest:')) window.__progressWrites.push(key); return original.call(this, key, value); };
  });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() !== 'error') return; const entry = { text: message.text(), location: message.location() }; if (!runner.take(entry)) consoleErrors.push(entry); });
  page.on('response', (response) => { if (response.status() >= 400) failedResponses.push({ url: response.url(), status: response.status() }); });
  return context;
}

const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const mainImage = () => page.locator('.unreal-preview-frame img');
const viewButton = (render) => page.getByRole('group', { name: 'Character views', exact: true }).getByRole('button', { name: render.label, exact: true });

async function shown(render) {
  if (render.video) {
    const video = page.locator('.unreal-preview-frame video');
    await video.waitFor();
    assert.equal(await video.getAttribute('src'), unrealRenderUrl(render.video));
    assert.equal(await video.getAttribute('poster'), unrealRenderUrl(render));
    assert.equal(await video.getAttribute('aria-label'), render.alt);
    assert.equal(await video.evaluate((el) => el.controls && el.playsInline && !el.autoplay && el.preload === 'none'), true);
    assert.deepEqual(await video.evaluate(async (el) => {
      const poster = new Image();
      poster.src = el.poster;
      await poster.decode();
      return [poster.naturalWidth, poster.naturalHeight];
    }), [render.width, render.height]);
    assert.equal(await viewButton(render).locator('img').getAttribute('src'), unrealRenderUrl(render.thumbnail));
  } else {
    await page.waitForFunction((url) => {
      const image = document.querySelector('.unreal-preview-frame img');
      return image?.complete && image.naturalWidth > 0 && new URL(image.src).pathname === url;
    }, unrealRenderUrl(render));
    assert.deepEqual(await mainImage().evaluate((image) => [image.naturalWidth, image.naturalHeight]), [render.width, render.height]);
    assert.equal(await mainImage().getAttribute('alt'), render.alt);
  }
  assert.equal(await page.locator('.unreal-preview-viewer figcaption strong').innerText(), render.title);
  assert.equal(await page.locator('.unreal-preview-viewer figcaption a').getAttribute('href'), unrealRenderUrl(render));
  assert.equal(await viewButton(render).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.unreal-preview-views button[aria-pressed="true"]').count(), 1);
}

async function playStudy() {
  const video = page.locator('.unreal-preview-frame video');
  assert.equal(await video.evaluate((el) => el.paused), true);
  await video.evaluate((el) => el.play());
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.1);
  const media = await video.evaluate((el) => {
    el.pause();
    el.currentTime = el.duration - 0.25;
    return [el.videoWidth, el.videoHeight, el.duration];
  });
  assert.deepEqual(media.slice(0, 2), [study.video.width, study.video.height]);
  assert.ok(Math.abs(media[2] - study.video.duration) < 0.05);
  await page.waitForFunction(() => {
    const el = document.querySelector('video');
    return el.paused && !el.seeking && el.currentTime >= el.duration - 0.3;
  });
}

async function capture(name) {
  const file = resolve(artifacts, `${name}.png`);
  const data = await page.screenshot({ path: file, fullPage: true });
  images.push({ name, path: file, bytes: data.length });
}

async function previewReady() {
  await page.getByRole('heading', { level: 1, name: 'A first look at the new fighter.', exact: true }).waitFor();
  await shown(UNREAL_CHARACTER_RENDERS[0]);
}

try {
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  const desktop = await open({ viewport: { width: 1440, height: 1000 } });
  await page.goto(`${base}${UNREAL_PREVIEW_PATH}`); await previewReady();
  assert.match(await page.locator('.unreal-preview-intro').innerText(), /UNREAL CHARACTER PREVIEW/);
  assert.match(await page.locator('.unreal-preview-intro').innerText(), /Stills and video/);
  assert.match(await page.locator('.unreal-preview-notes').innerText(), /Technique animations in Academy and Training move to Unreal clips one technique at a time/);
  assert.equal(await page.locator('.unreal-preview-badge').innerText(), 'Unreal Engine capture · still image');
  assert.equal(await page.title(), 'Unreal character preview · JiuQuest');
  assert.equal(await page.getByRole('link', { name: /^Return to JiuQuest/ }).getAttribute('href'), '/');
  checks.push('The gallery identifies its captured media and opens on the original white-gi still.');

  await capture('desktop-white-gi');
  for (const render of [...UNREAL_CHARACTER_RENDERS.slice(1), UNREAL_CHARACTER_RENDERS[0]]) {
    await viewButton(render).click(); await shown(render);
    if (render !== UNREAL_CHARACTER_RENDERS[0]) await capture(`desktop-${render.id}`);
  }
  assert.equal(await page.locator('.unreal-preview-views button').count(), UNREAL_CHARACTER_RENDERS.length);
  await page.waitForFunction(() => [...document.querySelectorAll('.unreal-preview-views img')].every((thumb) => thumb.complete && thumb.naturalWidth > 0));
  const frame = await page.locator('.unreal-preview-frame').boundingBox();
  assert.ok(Math.abs(frame.width / frame.height - 1018 / 556) < 0.01, 'Desktop shows the whole capture, uncropped.');
  await viewButton(UNREAL_CHARACTER_RENDERS[2]).focus(); await page.keyboard.press('Enter'); await shown(UNREAL_CHARACTER_RENDERS[2]);
  checks.push('All four entries can be selected, full-size stills decode at their recorded dimensions, and keyboard selection works.');

  assert.equal(await page.locator('canvas, iframe, video, .unity-stage, .app-shell').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__progressWrites), []);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('jiuquest:')).length), 0);
  checks.push('Still entries mount no video or game shell and create no saved progress.');

  const studioHref = `${base}${UNREAL_PREVIEW_PATH}&still=forearm-study`;
  const studyRequests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === unrealRenderUrl(study.video)) studyRequests.push(request.url());
  });
  await page.goto(studioHref); await shown(study);
  assert.deepEqual(studyRequests, [], 'the paused studio entry should not fetch the MP4 before playback');
  await playStudy();
  assert.ok(studyRequests.length > 0, 'playback fetches the MP4');
  const fullImage = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Open the full-size still' }).click();
  const imageTab = await fullImage;
  await imageTab.waitForLoadState();
  assert.equal(new URL(imageTab.url()).pathname, unrealRenderUrl(study));
  assert.deepEqual(await imageTab.locator('img').evaluate((el) => [el.naturalWidth, el.naturalHeight]), [study.width, study.height]);
  await imageTab.close();
  await viewButton(UNREAL_CHARACTER_RENDERS[0]).click(); await shown(UNREAL_CHARACTER_RENDERS[0]);
  assert.equal(new URL(page.url()).searchParams.has('still'), false);
  await page.goBack(); await shown(study);
  await page.reload(); await shown(study);
  await page.goForward(); await shown(UNREAL_CHARACTER_RENDERS[0]);
  await page.goto(`${base}${UNREAL_PREVIEW_PATH}&still=unknown`); await shown(UNREAL_CHARACTER_RENDERS[0]);
  checks.push('The direct studio URL, history, refresh, unknown selection fallback, full-size still, video playback, pause and seek all work.');

  await page.getByRole('link', { name: /^Return to JiuQuest/ }).click();
  await page.getByRole('button', { name: 'Training', exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('preview'), false);
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 740 : 1000 });
    await page.locator('.dashboard-center .hero-stage').waitFor();
    assert.equal(await page.locator('.showcase-strip, .showcase-card').count(), 0);
    assert.equal(await page.locator('.mode-cards, .mode-card').count(), 0);
    for (const name of ['Training', 'Academy']) {
      await page.getByRole('button', { name, exact: true }).waitFor();
    }
    assert.equal(await page.locator('a[href*="preview=unreal"]').count(), 0);
    assert.equal(await page.getByText(/Unreal Character Preview/i).count(), 0);
    assert.equal(await fits(), true, 'Overview must fit the viewport.');
    await capture(width === 320 ? 'overview-phone' : 'overview-desktop');
  }
  checks.push('Overview keeps Training and Academy in navigation, without shortcut cards or the fighter showcase on desktop and phone.');
  await desktop.close();

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 740 }, { width: 844, height: 390 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    await page.goto(`${base}${UNREAL_PREVIEW_PATH}`); await previewReady();
    assert.equal(await fits(), true, `${viewport.width}x${viewport.height} must not scroll sideways`);
    const stage = await page.locator('.unreal-preview-frame').boundingBox();
    layouts.push({ viewport, stage });
    assert.ok(stage.width >= viewport.width - 40, 'the capture uses the phone width');
    if (viewport.height > viewport.width) assert.ok(stage.height >= 340, 'an upright phone shows a tall capture');
    else assert.ok(stage.height <= viewport.height, 'a sideways phone shows the whole capture at once');
    for (const button of await page.locator('.unreal-preview-views button').all()) assert.ok((await button.boundingBox()).height >= 44);
    for (const render of UNREAL_CHARACTER_RENDERS.slice(1)) {
      await viewButton(render).tap(); await shown(render);
      assert.equal(await fits(), true);
    }
    const film = page.locator('.unreal-preview-frame video');
    assert.equal(await film.evaluate((el) => getComputedStyle(el).objectFit), 'contain');
    const box = await film.boundingBox();
    const picture = await page.locator('.unreal-preview-film').boundingBox();
    assert.ok(Math.abs(picture.width / picture.height - 4 / 3) < 0.01, 'the studio capture keeps its full 4:3 frame');
    assert.ok(box.height >= picture.height + 64 && Math.abs(box.width - picture.width) < 1,
      'the player has space below the wrist for native controls');
    assert.ok((await page.locator('.unreal-preview-viewer figcaption').boundingBox()).y >= box.y + box.height - 1);
    if (viewport.width > viewport.height) assert.ok(box.height < viewport.height);
    if (viewport.width === 390) await playStudy();
    await capture(`phone-${viewport.width}x${viewport.height}`);
    assert.deepEqual(await page.evaluate(() => window.__progressWrites), []);
    await phone.close();
  }
  checks.push('Upright, small and sideways phone viewports show a large capture, 44-pixel view controls and no sideways scrolling.');

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every preview asset must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, layouts, images: images.length, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true, timeout: 10000 }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, layouts, images, pageErrors: errors, consoleErrors, runnerErrors: runner.errors, failedResponses });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
}
