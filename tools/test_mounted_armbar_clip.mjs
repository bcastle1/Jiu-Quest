// Real release-media check, deliberately separate from fixture suites.
// Run after importing both performers' mounted-armbar clips and building dist:
//   node tools/test_mounted_armbar_clip.mjs
// JIUQUEST_PREVIEW_URL can target that same release on a preview/live host.
// No assets, catalog entries, game outcomes or network responses are replaced.
// Browser success verifies delivery/playback; it does not accept choreography.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { trainingStartPositions } from '../src/data/curriculum.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { unrealClipViews } from '../src/unreal/techniqueClips.js';
import { techniqueClipReady } from '../src/unreal/techniquePicture.js';
import {
  CARD, MAT, checkArenaWin, checkLegend, checkTraining, checkTrainingReducedMotion,
  clipState, curriculumMove, fits, legendLines, playArena, techniqueStage, watchUnity,
} from './unreal_technique_checks.mjs';
import { runnerNetwork } from './runner_network.mjs';

const MOVE = 'straight_armlock_mount';
const move = curriculumMove(MOVE);
const views = Object.fromEntries(['fighter', 'opponent'].map((side) => [side, unrealClipViews(MOVE, side)]));
const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'mounted-armbar-clip');
const runner = runnerNetwork('mounted-armbar-clip');
const checks = [], media = [], screenshots = [], layouts = [], playback = [];
const pageErrors = [], consoleErrors = [], failedResponses = [];
const report = {
  startedAtUtc: new Date().toISOString(), status: 'running', moveId: MOVE,
  scope: 'Actual catalog-pinned MP4/poster files in desktop Chromium and phone viewport emulation. No fixtures, Unreal runtime, physical phone, or choreography acceptance.',
};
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
  assert.equal(techniqueClipReady(MOVE, unrealClipViews), true,
    'Import real mounted-armbar clips for both performers before running; no fallback or fixture is accepted here');
  for (const clip of Object.values(views).flat()) {
    assert.notEqual(clip.draft, true, 'This suite checks the normal published catalog path');
    assert.equal(clip.loops, false);
    for (const [kind, bytes, sha256] of [['video', clip.bytes, clip.sha256], ['poster', clip.posterBytes, clip.posterSha256]]) {
      const path = clip[kind];
      assert.ok(path.startsWith(`/assets/unreal-clips/${MOVE}/`) && !path.includes('..'), 'Only this exact technique folder is valid');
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
  checks.push('Both performers have the exact mounted-armbar media; all fetched MP4/poster byte lengths and SHA-256 hashes match the source catalog.');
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
      let state = 20261129;
      Math.random = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = Math.imul(state ^ (state >>> 15), state | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
      };
    }, { saved: JSON.stringify({ selectedFighterId: 'armbar-review', fighters: [{ id: 'armbar-review', name: 'Armbar Review', matches: 1000, progress: { [move.id]: 50, 'trap-roll-escape': 50, 'double-leg-takedown': 50, 'rear-naked-choke': 50, 'triangle-choke': 50 } }] }) });
  }
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const entry = { text: message.text(), location: message.location() };
    if (!runner.take(entry)) consoleErrors.push(entry);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push({ url: response.url(), status: response.status() });
  });
  return context;
}

async function capture(name) {
  const path = resolve(artifacts, `${name}.png`);
  await page.screenshot({ path, fullPage: false });
  screenshots.push({ name, path });
}

async function settleDefaultTrainingPreview(trainingPage) {
  // Opening Training starts its real default rear-naked-choke Unity preview.
  // Finish that startup before the shared helper marks requests and clicks the
  // mounted armbar. No request after that mark is filtered or exempted.
  const defaultMove = curriculumMove('rear_naked_choke');
  await trainingPage.waitForFunction((name) => document.querySelector('.technique-head h1')?.textContent === name, defaultMove.name);
  await trainingPage.waitForFunction((selector) =>
    ['ready', 'error'].includes(document.querySelector(`${selector} .unity-stage`)?.dataset.unityStatus),
  CARD, { timeout: 95000 });
  const stage = trainingPage.locator(`${CARD} .unity-stage`);
  assert.equal(await stage.getAttribute('data-unity-status'), 'ready', await stage.innerText());
  assert.equal(await stage.getByRole('button', { name: 'Play animation', exact: true }).isEnabled(), true,
    'The real default Unity preview must finish preparing its move before selecting the armbar');
  await trainingPage.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  checks.push('The default rear-naked-choke Unity preview reached ready before marking requests and selecting the mounted armbar.');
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

async function studyControls(label, touch = false) {
  const stage = techniqueStage(page, CARD);
  const current = await clipState(page, CARD);
  const clip = views.fighter.find((item) => item.camera === current.camera);
  await verifyDecoded(CARD, clip);
  const slider = stage.getByRole('slider', { name: 'Review movement', exact: true });
  // The shared check measures quarter speed. Check the remaining button rates
  // explicitly too, then use a pointer/touch gesture to scrub real decoded video.
  for (const [name, rate] of [['0.5×', 0.5], ['1×', 1]]) {
    await stage.getByRole('group', { name: 'Playback speed', exact: true }).getByRole('button', { name, exact: true }).click();
    const state = await clipState(page, CARD);
    assert.deepEqual([state.rate, state.defaultRate], [rate, rate]);
  }
  for (const fraction of [0.2, 0.5, 0.9]) {
    await slider.scrollIntoViewIfNeeded();
    const box = await slider.boundingBox();
    assert.ok(box && box.width > 40);
    const x = box.x + 8 + fraction * (box.width - 16), y = box.y + box.height / 2;
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await page.waitForFunction((selector) => {
      const video = document.querySelector(`${selector} video`);
      return video?.readyState >= 2 && video.paused && !video.seeking;
    }, CARD, { timeout: 15000 });
    const state = await clipState(page, CARD);
    assert.ok(Math.abs(state.frame / (clip.frames - 1) - fraction) < 0.07, `${label}: pointer scrub reaches the requested part of the movement`);
    assert.ok(Math.abs(state.time - (state.frame + 0.5) / clip.fps) <= 1 / clip.fps, `${label}: the displayed frame follows the scrubber`);
    await capture(`${label}-phase-${Math.round(fraction * 100)}`);
  }
  checks.push(`${label}: half and normal speeds set their actual playback rates; pointer/touch scrubbing holds decoded movement at 20%, 50% and 90%.`);
}

async function phoneLayout(viewport) {
  const stage = techniqueStage(page, CARD);
  await stage.scrollIntoViewIfNeeded();
  assert.equal(await fits(page), true, `${viewport.width}px viewport has no horizontal overflow`);
  const box = await stage.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1);
  const buttons = await stage.getByRole('button').all();
  // A single-camera study legitimately has four buttons: play + three speeds.
  assert.equal(buttons.length, 4 + (views.fighter.length > 1 ? views.fighter.length : 0));
  const heights = await Promise.all(buttons.map(async (button) => (await button.boundingBox()).height));
  assert.ok(heights.every((height) => height >= 44), 'Every available study button has a 44px tap target');
  const legend = checkLegend(await legendLines(page, CARD), `${viewport.width}px mounted-armbar legend`);
  layouts.push({ viewport, stage: box, heights, legend });
}

async function opponentArena(base, unity) {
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
    const unityMark = unity.count();
    await page.getByRole('button', { name: 'Submit sequence', exact: true }).click();
    const outcome = page.locator('.arena-outcome');
    await outcome.waitFor();
    const headline = (await outcome.locator('span').first().innerText()).replace(/\s+/g, ' ').trim();
    const opponentWon = (await outcome.getAttribute('class')).includes('is-opponent');
    headlines.push(headline);
    if (!opponentWon || !(headline.endsWith(` executes ${move.name}`) || headline.endsWith(` with ${move.name}`))) continue;
    const win = { performer: 'opponent', headline, unityMark, stanceBox: null };
    await checkArenaWin(page, { win, moveId: MOVE, views, unity, title: move.name });
    const state = await clipState(page, MAT);
    await verifyDecoded(MAT, views.opponent.find((clip) => clip.camera === state.camera));
    await capture('arena-opponent-mounted-armbar');
    return { attempts: attempt, start, headline };
  }
  assert.fail(`The real opponent did not win the mounted armbar in 150 bottom-mount exchanges: ${JSON.stringify(headlines)}`);
}

try {
  // Fail early when the actual media has not arrived. Never create stand-ins.
  assert.equal(techniqueClipReady(MOVE, unrealClipViews), true, 'Mounted-armbar performer pair is not imported yet; build with the real media before running this suite');
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  report.base = base;
  await verifyMedia(base);
  browser = runner.closingIdleFirst(await chromium.launch({
    headless: true, args: ['--enable-unsafe-swiftshader'],
    ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}),
    ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}),
  }));
  report.browserVersion = browser.version();
  let context = await open();
  await checkTraining(page, { base, moveId: MOVE, views: views.fighter, unity: watchUnity(page), capture, checks, beforeMark: settleDefaultTrainingPreview });
  await studyControls('desktop');
  await context.close();

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 740 }]) {
    context = await open({ viewport, isMobile: true, hasTouch: true });
    // Full replay, speed and keyboard/frame checks also run at phone dimensions.
    await checkTraining(page, { base, moveId: MOVE, views: views.fighter, unity: watchUnity(page), capture: (name) => capture(`${viewport.width}-${name}`), checks, beforeMark: settleDefaultTrainingPreview });
    await studyControls(`phone-${viewport.width}`, true);
    await phoneLayout(viewport);
    await context.close();
  }

  context = await open({ reducedMotion: 'reduce' });
  await checkTrainingReducedMotion(page, { base, moveId: MOVE, views: views.fighter, checks });
  await capture('training-reduced-motion-after-play');
  await context.close();

  context = await open({}, true);
  let unity = watchUnity(page);
  report.arenaFighter = await playArena(page, {
    base, moveId: MOVE, unity, want: (seen) => seen.fighter >= 2,
    onWin: async (win) => {
      await checkArenaWin(page, { win, moveId: MOVE, views, unity, title: move.name });
      const state = await clipState(page, MAT);
      await verifyDecoded(MAT, views[win.performer].find((clip) => clip.camera === state.camera));
      await capture(`arena-${win.performer}-mounted-armbar-${win.count}`);
    },
  });
  await context.close();
  context = await open({}, true);
  unity = watchUnity(page);
  report.arenaOpponent = await opponentArena(base, unity);
  await context.close();
  checks.push('The real Arena plays the fighter clip on two separate top-mount wins and the opponent clip on a bottom-mount loss, each from the beginning.');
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
