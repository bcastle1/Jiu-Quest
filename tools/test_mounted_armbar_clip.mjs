// Check the reviewed wide match-result films through the normal Training and Arena UI.
// Run after release:build, or set JIUQUEST_PREVIEW_URL to a host serving the same commit.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { trainingStartPositions } from '../src/data/curriculum.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { techniqueClipReady } from '../src/unreal/techniquePicture.js';
import {
  CARD, MAT, checkLegend, openTrainingTechnique,
  curriculumMove, fits, legendLines, playArena, techniqueStage,
} from './unreal_technique_checks.mjs';
import { runnerNetwork } from './runner_network.mjs';

const MOVE = 'straight_armlock_mount';
const move = curriculumMove(MOVE);
const views = Object.fromEntries(['fighter', 'opponent'].map((side) => [side, gameplayClipViews(MOVE, side)]));
const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'mounted-armbar-clip');
const runner = runnerNetwork('mounted-armbar-clip');
const checks = [], media = [], screenshots = [], layouts = [], playback = [];
const pageErrors = [], consoleErrors = [], failedResponses = [];
const report = {
  startedAtUtc: new Date().toISOString(), status: 'running', moveId: MOVE,
  scope: 'Catalog-pinned match-result video in desktop Chromium and phone layouts. Arena uses local test progress and seeded random draws. The UI resolves the match.',
};
let expectedMissingPath;
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
let browser, server, page;
await mkdir(artifacts, { recursive: true });

async function staticSite() {
  await stat(resolve(root, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
      const body = await readFile(file);
      const headers = { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, body.length - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
        if (start > end || start >= body.length) { response.writeHead(416, { 'Content-Range': `bytes */${body.length}` }); response.end(); return; }
        response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${body.length}`, 'Content-Length': end - start + 1 });
        response.end(body.subarray(start, end + 1));
        return;
      }
      response.writeHead(200, { ...headers, 'Content-Length': body.length });
      response.end(body);
    } catch { response.writeHead(404); response.end('Not found'); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return runner.serving(server);
}

async function verifyMedia(base) {
  assert.equal(move.name, 'Straight Arm Lock');
  assert.equal(techniqueClipReady(MOVE, gameplayClipViews), true,
    'The match finish requires an outcome for each winner');
  assert.deepEqual(Object.values(views).map(side => side.map(clip => clip.camera)), [['wide'], ['wide']]);
  for (const clip of Object.values(views).flat()) {
    assert.equal(clip.kind, 'outcome');
    assert.notEqual(clip.draft, true, 'This suite checks the normal published catalog path');
    assert.equal(clip.loops, false);
    for (const [kind, bytes, sha256] of [['video', clip.bytes, clip.sha256], ['poster', clip.posterBytes, clip.posterSha256]]) {
      const path = clip[kind];
      assert.equal(path, `/assets/unreal-outcomes/straight-armlock/${clip.performerSide}-wide.${kind === 'video' ? 'mp4' : 'webp'}`);
      assert.match(sha256, /^[a-f0-9]{64}$/);
      const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(60000) });
      assert.equal(response.status, 200, `${path} loads from the tested host`);
      assert.match(response.headers.get('content-type') || '', kind === 'video' ? /^video\/mp4\b/ : /^image\//);
      const body = Buffer.from(await response.arrayBuffer());
      assert.equal(body.length, bytes, `${path} byte length matches the release catalog`);
      assert.equal(createHash('sha256').update(body).digest('hex'), sha256, `${path} hash matches the release catalog`);
      media.push({ performer: clip.performerSide, camera: clip.camera, kind, path, bytes, sha256 });
    }
  }
  checks.push('Both winners have the exact wide outcome media; all fetched MP4/poster byte lengths and SHA-256 hashes match the source catalog.');
}

async function open(options = {}, arena = false) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'no-preference', ...options });
  if (arena) {
    // A returning test player, with deterministic randomness. Outcomes still
    // come from the real game's rules and are exercised through its controls.
    await context.addInitScript(({ saved }) => {
      if (!sessionStorage.getItem('armbar-seeded')) {
        sessionStorage.setItem('armbar-seeded', '1');
        localStorage.setItem('jiuquest:v1', saved);
      }
      let state = 20261128;
      Math.random = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = Math.imul(state ^ (state >>> 15), state | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
      };
    }, { saved: JSON.stringify({ selectedFighterId: 'armbar-review', fighters: [{ id: 'armbar-review', name: 'Armbar Review', matches: 1000, progress: { [move.id]: 50 } }] }) });
  }
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const entry = { text: message.text(), location: message.location() };
    if (expectedMissingPath && entry.location?.url && new URL(entry.location.url).pathname === expectedMissingPath) return;
    if (!runner.take(entry)) consoleErrors.push(entry);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && new URL(response.url()).pathname !== expectedMissingPath) failedResponses.push({ url: response.url(), status: response.status() });
  });
  return context;
}

async function capture(name) {
  const path = resolve(artifacts, `${name}.png`);
  await page.screenshot({ path, fullPage: false });
  screenshots.push({ name, path });
}

async function verifyDecoded(scope, clip) {
  const actual = await techniqueStage(page, scope).locator('video').evaluate((video) => ({
    path: new URL(video.currentSrc || video.src).pathname,
    width: video.videoWidth, height: video.videoHeight, duration: video.duration, error: video.error?.code ?? null,
  }));
  assert.deepEqual([actual.path, actual.width, actual.height, actual.error], [clip.video, clip.width, clip.height, null]);
  assert.ok(Math.abs(actual.duration - clip.frames / clip.fps) <= 1 / clip.fps + 0.01, 'Decoded duration agrees with the imported frame count');
  playback.push({ scope, performer: clip.performerSide, camera: clip.camera, ...actual });
}

async function enterTraining(base) {
  await page.goto(`${base}/`);
  await page.getByRole('button', { name: 'Training', exact: true }).click();
  await openTrainingTechnique(page, move);
}

async function verifyOutcome(scope, side, { reduced = false } = {}) {
  const clip = views[side][0];
  const stage = techniqueStage(page, scope);
  await stage.waitFor();
  await stage.scrollIntoViewIfNeeded();
  assert.equal(await stage.getAttribute('data-move'), MOVE);
  assert.equal(await stage.getAttribute('data-performer'), side);
  assert.equal(await stage.getAttribute('data-camera'), 'wide');
  const heading = scope === CARD ? page.locator(`${CARD} .training-animation-head h3`) : stage.locator('.unreal-clip-heading span');
  assert.equal((await heading.textContent()).trim(), 'Match finish');
  const other = side === 'fighter' ? 'opponent' : 'fighter';
  const legend = stage.locator('.unreal-clip-legend');
  assert.match(await legend.locator(`[data-side="${side}"]`).innerText(), /\bwins\b/i);
  assert.match(await legend.locator(`[data-side="${other}"]`).innerText(), /\btaps\b/i);
  assert.equal(await stage.getByRole('button').count(), 1, 'One play/pause/replay control for a single wide shot');
  assert.equal(await stage.getByRole('slider').count(), 0);
  const video = stage.locator('video');
  await page.waitForFunction((selector) => document.querySelector(`${selector} .unreal-clip-stage video`)?.readyState >= 2, scope);
  assert.equal(await video.evaluate(v => new URL(v.poster).pathname), clip.poster);
  assert.equal(await video.evaluate(v => v.playbackRate), 1);
  assert.equal(await video.evaluate(v => v.dataset.checkedOutcome), undefined, 'A new result has its own video');
  if (reduced) {
    const play = stage.getByRole('button', { name: 'Play', exact: true });
    assert.equal(await video.evaluate(v => v.paused && v.currentTime === 0), true);
    await play.focus();
    await play.press('Enter');
  }
  await page.waitForFunction((selector) => document.querySelector(`${selector} .unreal-clip-stage video`)?.currentTime >= 0.15, scope);
  await verifyDecoded(scope, clip);
  await page.waitForFunction((selector) => document.querySelector(`${selector} .unreal-clip-stage video`)?.ended === true, scope, { timeout: clip.durationSeconds * 1000 + 15000 });
  const replay = stage.getByRole('button', { name: 'Replay', exact: true });
  assert.equal(await replay.isVisible(), true);
  await replay.press('Enter');
  await page.waitForFunction((selector) => {
    const v = document.querySelector(`${selector} .unreal-clip-stage video`);
    return v && !v.ended && !v.paused && v.currentTime < v.duration / 2;
  }, scope);
  await video.evaluate(v => { v.dataset.checkedOutcome = 'seen'; });
}

async function verifyFailureFallback(base) {
  const requested = [];
  const target = views.fighter[0].video;
  expectedMissingPath = target;
  await page.route('**' + target, route => route.fulfill({ status: 404, body: 'Missing outcome for fallback check' }));
  page.on('request', request => requested.push(new URL(request.url()).pathname));
  await enterTraining(base);
  await page.getByRole('heading', { name: /^Position reference$/i }).waitFor();
  assert.ok(requested.includes(target));
  assert.equal(await techniqueStage(page, CARD).count(), 0);
  assert.equal(await page.locator(`${CARD} .grappling-snapshot-stage`).count(), 1);
  assert.ok(!requested.some(path => path.includes('/unreal-clips/straight_armlock_mount/') || path === views.opponent[0].video));
  checks.push('An unavailable outcome returns the Training card to its position reference.');
}

async function phoneLayout(viewport) {
  const stage = techniqueStage(page, CARD);
  await stage.scrollIntoViewIfNeeded();
  assert.equal(await fits(page), true, `${viewport.width}px viewport has no horizontal overflow`);
  const box = await stage.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1);
  const buttons = await stage.getByRole('button').all();
  assert.equal(buttons.length, 1);
  const heights = await Promise.all(buttons.map(async (button) => (await button.boundingBox()).height));
  assert.ok(heights.every((height) => height >= 44), 'The playback control has a 44px tap target');
  const legend = checkLegend(await legendLines(page, CARD), `${viewport.width}px mounted-armbar legend`);
  layouts.push({ viewport, stage: box, heights, legend });
}

async function opponentArena(base) {
  const start = getPositionForSide(createArenaState(move.starts[0]), 'opponent');
  assert.ok(trainingStartPositions.includes(start), 'The Arena offers the player position that puts the opponent in top mount');
  await page.goto(`${base}/`);
  await page.getByRole('button', { name: 'Arena', exact: true }).click();
  page.on('dialog', (dialog) => dialog.accept());
  const headlines = [];
  for (let attempt = 1; attempt <= 150; attempt += 1) {
    const startButton = page.getByRole('button', { name: 'Position Start', exact: true });
    if (await startButton.isVisible()) {
      await page.getByLabel('Your starting position', { exact: true }).selectOption(start);
      await startButton.click();
    } else await page.locator('.arena-page-heading').getByRole('button', { name: 'Restart match' }).click();
    const choices = page.locator('.combat-moves .combat-group').first().locator('button:not([disabled])');
    await choices.first().waitFor();
    // From bottom mount the player cannot select a top-mount armbar. Let the
    // real rival choose and win it; never inject a fabricated result.
    await choices.first().click();
    await page.locator('.sequence-panel .order-stack').waitFor();
    await page.getByRole('button', { name: 'Submit sequence', exact: true }).click();
    const outcome = page.locator('.arena-outcome');
    await outcome.waitFor();
    const headline = (await outcome.locator('span').first().innerText()).replace(/\s+/g, ' ').trim();
    const opponentWon = (await outcome.getAttribute('class')).includes('is-opponent');
    headlines.push(headline);
    if (!opponentWon || !(headline.endsWith(` executes ${move.name}`) || headline.endsWith(` with ${move.name}`))) continue;
    await verifyOutcome(MAT, 'opponent');
    const label = await techniqueStage(page, MAT).locator('video').getAttribute('aria-label');
    assert.ok(label.includes('Ryu Tanaka wins') && headline.includes('Ryu Tanaka'), 'The film and the outcome name the same winner');
    await capture('arena-opponent-mounted-armbar');
    return { attempts: attempt, start, headline };
  }
  assert.fail(`The real opponent did not win the mounted armbar in 150 bottom-mount exchanges: ${JSON.stringify(headlines)}`);
}

try {
  // Fail early when the actual media has not arrived. Never create stand-ins.
  assert.equal(techniqueClipReady(MOVE, gameplayClipViews), true, 'Build with the two published outcome films before running this suite');
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  report.base = base;
  await verifyMedia(base);
  browser = runner.closingIdleFirst(await chromium.launch({
    headless: true, args: ['--enable-unsafe-swiftshader'],
    ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}),
    ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}),
  }));
  report.browserVersion = browser.version();
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
    const phone = viewport.width < 500;
    const context = await open({ viewport, isMobile: phone, hasTouch: phone });
    await enterTraining(base);
    await verifyOutcome(CARD, 'fighter');
    if (phone) await phoneLayout(viewport);
    await capture('training-' + viewport.width);
    await context.close();
  }
  let context = await open({ reducedMotion: 'reduce' });
  await enterTraining(base);
  await verifyOutcome(CARD, 'fighter', { reduced: true });
  await context.close();
  checks.push('Training plays the wide finish on desktop and both phone widths. Reduced motion waits for keyboard Play; Replay restarts it.');

  context = await open({}, true);
  report.arenaFighter = await playArena(page, {
    base, moveId: MOVE, want: (seen) => seen.fighter >= 2,
    onWin: async win => {
      await verifyOutcome(MAT, win.performer);
      const label = await techniqueStage(page, MAT).locator('video').getAttribute('aria-label');
      assert.ok(label.includes('Armbar Review wins') && win.headline.includes('Armbar Review'), 'The film and the outcome name the same winner');
      await capture(`arena-${win.performer}-${win.count}`);
    },
  });
  await context.close();
  context = await open({}, true);
  report.arenaOpponent = await opponentArena(base);
  await context.close();
  checks.push('Two player wins and an opponent win each show a new, performer-correct outcome.');

  context = await open();
  await verifyFailureFallback(base);
  await context.close();
  expectedMissingPath = null;
  assert.deepEqual(pageErrors, [], 'No uncaught browser errors');
  assert.deepEqual(consoleErrors, [], 'No unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'All requested release files load');
  report.status = 'passed';
  console.log(JSON.stringify({ status: report.status, checks, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed';
  report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await capture('failure').catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, media, screenshots, layouts, playback, pageErrors, consoleErrors, failedResponses, runnerErrors: runner.errors });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
}
