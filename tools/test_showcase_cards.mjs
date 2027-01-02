// Verify the Overview omits the fighter showcase and keeps the Academy faceoff on desktop and phone.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import showcaseCards from '../src/showcaseCards.data.js';
import { runnerNetwork } from './runner_network.mjs';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'showcase-cards');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], failedResponses = [], layouts = [];
const runner = runnerNetwork('showcase-cards');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'Overview without the showcase, with the Academy video in desktop Chromium with phone viewport emulation.' };
let browser, server, page;

async function staticSite() {
  await stat(resolve(root, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      response.end(body);
    } catch { response.writeHead(404); response.end('Not found'); }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  runner.serving(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function open(options) {
  const context = await browser.newContext({ reducedMotion: 'reduce', deviceScaleFactor: 1, ...options });
  page = await context.newPage();
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/assets/showcase/')) showcaseRequests.push(request.url());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() !== 'error') return; const entry = { text: message.text(), location: message.location() }; if (!runner.take(entry)) consoleErrors.push(entry); });
  page.on('response', (response) => { if (response.status() >= 400) failedResponses.push({ url: response.url(), status: response.status() }); });
  return context;
}

// Keep the sport's name together even when the title spans two lines.
async function checkTitle(width) {
  const title = page.getByRole('heading', { name: 'JIUQUEST JIU-JITSU', exact: true });
  await title.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const fits = await title.evaluate((heading) => {
    const range = document.createRange();
    range.selectNodeContents(heading.querySelector('span'));
    const [line, extra] = range.getClientRects();
    const frame = heading.closest('.hero-stage').getBoundingClientRect();
    return !extra && line.width > 0 && line.left >= frame.left && line.right <= frame.right;
  });
  assert.ok(fits, `JIU-JITSU fits on one line within the ${width}-pixel Overview`);
}

const showcaseRequests = [];
async function checkOverview(viewport) {
  await checkTitle(viewport.width);
  const control = await page.locator('.faceoff-playback').boundingBox();
  const clip = await page.locator('.arena-faceoff video').boundingBox();
  assert.ok(control.y + control.height <= clip.y, 'playback controls stay clear of both fighters');
  assert.equal(await page.locator('.showcase-strip, .showcase-card, img[src*="/assets/showcase/"]').count(), 0);
  assert.equal(await page.getByLabel('Example JiuQuest fighter styles').count(), 0);
  for (const { label } of showcaseCards) assert.equal(await page.getByText(label, { exact: true }).count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    viewport.width + '-pixel Overview must not scroll sideways');
  layouts.push({ viewport });
}

try {
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
    const desktop = await open({ viewport, reducedMotion: 'no-preference' });
    await page.goto(`${base}/`);
    await checkOverview(viewport);
    const file = resolve(artifacts, `desktop-${viewport.width}.png`);
    images.push({ name: `desktop-${viewport.width}`, path: file, bytes: (await page.screenshot({ path: file })).length });
    const faceoff = page.locator('.combat-card video');
    await faceoff.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('.combat-card video')?.currentTime > 0);
    assert.ok(await faceoff.evaluate(video => video.loop && video.muted && video.playsInline));
    await page.getByRole('button', { name: 'Pause faceoff' }).click();
    assert.ok(await faceoff.evaluate(video => video.paused));
    await page.goto(`${base}/#definitions`);
    const banner = page.locator('.definitions-hero img');
    await banner.evaluate(image => image.decode());
    assert.ok(await banner.evaluate(image =>
      image.clientWidth <= image.clientHeight * image.naturalWidth / image.naturalHeight + 2),
      'the Definitions banner preserves both crowns on wide screens');
    await desktop.close();
  }
  checks.push('The desktop Overview omits the fighter showcase.');
  checks.push('The faceoff plays silently inline on desktop and its pause button stops playback.');

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true });
    await page.goto(`${base}/`);
    await checkOverview(viewport);
    const file = resolve(artifacts, `phone-${viewport.width}.png`);
    images.push({ name: `phone-${viewport.width}`, path: file, bytes: (await page.screenshot({ path: file })).length });
    const faceoff = page.locator('.combat-card video');
    assert.ok(await faceoff.evaluate(video => video.paused && video.currentTime === 0 && Boolean(video.poster)));
    assert.equal(await faceoff.evaluate(video => getComputedStyle(video).objectFit), 'contain');
    await page.getByRole('button', { name: 'Play faceoff' }).click();
    await page.waitForFunction(() => document.querySelector('.combat-card video')?.currentTime > 0);
    await page.getByRole('button', { name: 'Insights', exact: true }).click();
    await page.locator('.insights-details-toggle').click();
    await page.locator('.rank-wall').dispatchEvent('error');
    const fallback = page.locator('.progress-profile-art.profile-art');
    const figure = fallback.locator('.unreal-athlete-stage-figure.is-ready');
    const floor = fallback.locator('.unreal-athlete-floor');
    await floor.waitFor();
    await figure.waitFor();
    const [box, body, mat] = await Promise.all([fallback, figure, floor].map(node => node.boundingBox()));
    assert.ok(body.x >= box.x - 1 && body.x + body.width <= box.x + box.width + 1,
      'the fallback portrait leaves the elbows inside the expanded rank card');
    assert.ok(Math.abs(body.height - mat.height) <= 1 && Math.abs(body.y - mat.y) <= 1,
      'the fallback mat follows the portrait on narrow screens');
    await phone.close();
  }
  checks.push('The phone Overview omits the showcase and fits at 390 and 320 pixels.');
  checks.push('The phone layout keeps the full faceoff frame and waits for Play when reduced motion is requested.');

  assert.deepEqual(showcaseRequests, [], 'Overview should not download any showcase portraits');
  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every picture must load');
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
