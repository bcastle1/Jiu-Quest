// Check the Straight Arm Lock film through the normal Training and Academy UI: the
// whole Rotoedge performance, with the real published media for both winners.
// Run after release:build, or set JIUQUEST_PREVIEW_URL to a host serving the same commit.
// Failure checks deliberately take away the opening model or film. All other
// requests and camera interactions use the real release.
// Browser success verifies delivery and playback; it does not review choreography.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { allMoves } from '../src/data/curriculum.js';
import { openingDownloadMB } from '../src/animation/openingDownload.js';
import { playToMount } from './arena_mount.mjs';
import { defaultNpcs } from '../src/storage.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { techniqueClipReady } from '../src/unreal/techniquePicture.js';
import {
  CARD, MAT, checkArenaWin, checkLegend, checkStudyFrame, checkStudyViewer, checkTraining, checkTrainingReducedMotion,
  clipState, curriculumMove, fits, legendLines, openTrainingTechnique, playArena, techniqueStage, watchUnity,
} from './unreal_technique_checks.mjs';
import { runnerNetwork } from './runner_network.mjs';
import { assertPlayerPixels, clothRuns, seekPausedFrame } from './clip_face_browser_checks.mjs';

import viewerFiles from '../unreal/ArmbarWeb/pages.json' with { type: 'json' };

const MOVE = 'straight_armlock_mount';
const HEADING = 'Full technique';
const VIEWER_MB = Math.ceil(Object.values(viewerFiles).reduce((sum, file) => sum + file.bytes, 0) / 1_000_000);
const FILM = { fps: 24, frames: 321, durationSeconds: 321 / 24 };
const OPENING_MODEL = '/assets/orbit/straight-arm-lock-opening.glb';
const OPENING_TEXTURE = '/assets/unreal-athlete/facial-hair-geometry/dean/stubble.png';
const move = curriculumMove(MOVE);
const filmViews = (search) => Object.fromEntries(['fighter', 'opponent'].map((side) => [side, gameplayClipViews(MOVE, side, search)]));
const views = filmViews('');
const registeredViews = filmViews('?studies=off');
const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'mounted-armbar-clip');
const runner = runnerNetwork('mounted-armbar-clip');
const checks = [], media = [], screenshots = [], layouts = [], playback = [];
const openingWinnerPictures = {};
const pageErrors = [], consoleErrors = [], failedResponses = [];
const report = {
  startedAtUtc: new Date().toISOString(), status: 'running', moveId: MOVE,
  scope: 'The personalized 3D cast, 321-frame fallback film and interactive opening in desktop Chromium and emulated phone layouts. Academy uses local test progress and seeded random draws. The game resolves every exchange.',
};
let expectedMissingPath, modelRequests, fullViewRequests;
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.glb': 'model/gltf-binary' };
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
  assert.equal(techniqueClipReady(MOVE, gameplayClipViews), true, 'The technique needs the film of each winner');
  assert.deepEqual(Object.values(views).map((side) => side.map((clip) => [clip.kind, clip.camera])), [[['film', 'film']], [['film', 'film']]]);
  assert.notEqual(views.fighter[0].sha256, views.opponent[0].sha256, 'Each winner has a render with the corresponding athlete performing');
  assert.notEqual(views.fighter[0].posterSha256, views.opponent[0].posterSha256, 'The posters distinguish the two athlete assignments');
  for (const clip of [...Object.values(views), ...Object.values(registeredViews)].flat()) {
    assert.notEqual(clip.draft, true, 'This suite checks the normal published path');
    assert.equal(clip.loops, false);
    assert.deepEqual({ fps: clip.fps, frames: clip.frames, durationSeconds: clip.durationSeconds }, FILM);
    for (const [kind, bytes, sha256] of [['video', clip.bytes, clip.sha256], ['poster', clip.posterBytes, clip.posterSha256]]) {
      const path = clip[kind];
      const stem = clip === registeredViews[clip.performerSide][0]
        ? `/assets/unreal-films/straight-armlock/${clip.performerSide}-${sha256.slice(0, 12)}`
        : `/assets/unreal-studies/straight-armlock-mount-${clip.performerSide}`;
      assert.equal(path, `${stem}.${kind === 'video' ? 'mp4' : 'webp'}`);
      assert.match(sha256, /^[a-f0-9]{64}$/);
      const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(60000) });
      assert.equal(response.status, 200, `${path} loads from the tested host`);
      assert.match(response.headers.get('content-type') || '', kind === 'video' ? /^video\/mp4\b/ : /^image\//);
      const body = Buffer.from(await response.arrayBuffer());
      assert.equal(body.length, bytes, `${path} byte length matches the film list`);
      assert.equal(createHash('sha256').update(body).digest('hex'), sha256, `${path} hash matches the film list`);
      media.push({ performer: clip.performerSide, camera: clip.camera, kind, path, bytes, sha256 });
    }
  }
  checks.push('Both winners resolve to the full 321-frame performance. Each MP4 and poster matches its published byte count and SHA-256.');
  const model = await readFile(new URL('../public' + OPENING_MODEL, import.meta.url));
  const response = await fetch(base + OPENING_MODEL, { signal: AbortSignal.timeout(60000) });
  assert.equal(response.status, 200, 'The opening GLB loads from the tested host');
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, createHash('sha256').update(model).digest('hex'), 'The deployed opening matches the reviewed model');
  media.push({ kind: 'opening-model', path: OPENING_MODEL, bytes: bytes.length, sha256 });
}

async function open(options = {}, arena = false, fallback = false) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'no-preference', ...options });
  const matchMoves = ['hip-toss', 'trap-roll-escape', move.id];
  await enableFullCurriculum(context, arena ? { arena: matchMoves } : {});
  if (arena) {
    const availability = Object.fromEntries(allMoves.map(item => [item.id, { arena: matchMoves.includes(item.id) }]));
    await context.route('**/api/move-availability', route => route.fulfill({ json: { version: 0, availability } }));
    // A returning test player, with deterministic randomness. Outcomes still
    // come from the real game's rules and are exercised through its controls.
    const player = { id: 'armbar-review', name: 'Armbar Review', look: 'unreal', athleteFace: 'aera', matches: 1000,
      watchedTechniques: matchMoves, progress: { [move.id]: 50, 'hip-toss': 5, 'trap-roll-escape': 5 } };
    const saved = { selectedFighterId: player.id, fighters: [player], npcs: [{ ...defaultNpcs[0] }],
      adminSettings: { algorithm: { npcVariance: 0 } } };
    if (!fallback) {
      // Use distinct saved faces and non-default jackets to expose role reversals.
      Object.assign(player, { giTop: '#b61f2b', giPants: '#1d7d68', emblem: 'none' });
      saved.npcs = [{ ...defaultNpcs[0], look: 'unreal', athleteFace: 'tuya', giTop: '#7d52ff', giPants: '#151922', emblem: 'phoenix' }];
      saved.selectedOpponentId = saved.npcs[0].id;
    }
    saved.npcs[0].difficulty = arena === 'opponent' ? 95 : 42;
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
    }, { saved: JSON.stringify(saved) });
  }
  page = await context.newPage();
  modelRequests = 0;
  fullViewRequests = 0;
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === OPENING_MODEL) modelRequests++;
    if (pathname.startsWith('/armbar/')) fullViewRequests++;
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const entry = { text: message.text(), location: message.location() };
    if (expectedMissingPath && entry.location?.url && new URL(entry.location.url).pathname === expectedMissingPath) return;
    // The personalized opening reads the original body's embedded textures from
    // this same file. Three reports each interrupted texture on cancel or 404.
    if (expectedMissingPath === OPENING_MODEL && entry.text.startsWith("THREE.GLTFLoader: Couldn't load texture ")) {
      const texture = entry.text.split(' ').at(-1);
      if (texture === 'Promise' || texture.split('?')[0].endsWith(OPENING_TEXTURE.slice('/assets'.length))) return;
    }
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

async function settleDefaultTrainingPreview(trainingPage) {
  // Opening Training starts its real default rear-naked-choke preview.
  // Finish that startup before the shared helper marks requests and clicks the
  // Straight Arm Lock. No request after that mark is filtered or exempted.
  const defaultMove = curriculumMove('rear_naked_choke');
  await trainingPage.waitForFunction((name) => document.querySelector('.technique-head h1')?.textContent === name, defaultMove.name);
  const [take] = gameplayClipViews('rear_naked_choke');
  if (take?.kind === 'film') {
    const player = techniqueStage(trainingPage, CARD);
    assert.equal(await player.getAttribute('data-move'), 'rear_naked_choke');
    assert.equal(await player.locator('video').evaluate(video => new URL(video.src).pathname), take.video);
    await trainingPage.waitForFunction((selector) => document.querySelector(`${selector} video`)?.readyState >= 2, CARD);
    return;
  }
  await trainingPage.waitForFunction((selector) =>
    ['ready', 'error'].includes(document.querySelector(`${selector} .unity-stage`)?.dataset.unityStatus),
  CARD, { timeout: 95000 });
  const stage = trainingPage.locator(`${CARD} .unity-stage`);
  assert.equal(await stage.getAttribute('data-unity-status'), 'ready', await stage.innerText());
  assert.equal(await stage.getByRole('button', { name: 'Play animation', exact: true }).isEnabled(), true,
    'The real default Unity preview must finish preparing its move before selecting the Straight Arm Lock');
  await trainingPage.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function verifyDecoded(scope, clip) {
  const actual = await techniqueStage(page, scope).locator('video').evaluate((video) => {
    const box = video.getBoundingClientRect();
    const viewport = video.closest('.unreal-clip-viewport').getBoundingClientRect();
    const fit = getComputedStyle(video).objectFit;
    const sameAspect = Math.abs(box.width - box.height * video.videoWidth / video.videoHeight) <= 1;
    return {
      path: new URL(video.currentSrc || video.src).pathname,
      width: video.videoWidth, height: video.videoHeight, duration: video.duration, error: video.error?.code ?? null,
      fit, fullFrame: fit === 'contain' || fit === 'scale-down' || sameAspect,
      insideViewport: box.width > 0 && box.height > 0 && box.left >= viewport.left - 1 && box.top >= viewport.top - 1
        && box.right <= viewport.right + 1 && box.bottom <= viewport.bottom + 1,
    };
  });
  assert.deepEqual([actual.path, actual.width, actual.height, actual.error], [clip.video, clip.width, clip.height, null]);
  assert.ok(Math.abs(actual.duration - FILM.durationSeconds) < 0.005, `The decoded film lasts ${FILM.durationSeconds} seconds (${actual.duration})`);
  assert.ok(actual.fullFrame && actual.insideViewport, `The ${scope} viewport shows the entire video frame (${JSON.stringify(actual)})`);
  playback.push({ scope, performer: clip.performerSide, camera: clip.camera, ...actual });
}

// The shared check plays the film to its end, replays it and measures quarter
// speed. Here: the other speeds, and the scrubber held at three parts of the
// technique by pointer or touch.
async function studyControls(label, touch = false) {
  const stage = techniqueStage(page, CARD);
  const [clip] = views.fighter;
  await verifyDecoded(CARD, clip);
  assert.equal(await stage.getByRole('group', { name: 'Camera view', exact: true }).count(), 0, 'The film is one directed shot: no camera buttons');
  const fullView = stage.getByRole('button', { name: 'Full 3D · Unreal 5.9', exact: true });
  const pair = await checkStudyViewer(page, CARD, '/armbar/', { sizeMB: VIEWER_MB });
  assert.ok((await fullView.getAttribute('title')).includes(`${VIEWER_MB} MB`));
  if (touch) assert.equal((await fullView.innerText()).trim(), 'Full 3D');
  else assert.ok((await fullView.innerText()).includes(`${VIEWER_MB} MB`), 'Show the download size on desktop');
  const buttonBox = await fullView.boundingBox();
  const stageBox = await stage.boundingBox();
  assert.ok(buttonBox && buttonBox.height >= 44 && buttonBox.x >= stageBox.x && buttonBox.x + buttonBox.width <= stageBox.x + stageBox.width + 1,
    `${label}: the full 3D button fits the study bar with a 44px tap target`);
  assert.equal(fullViewRequests, 0, 'Playing the film and canceling confirmation leave the separate viewer unloaded');
  checks.push(`${label}: Training confirms the full Unreal 5.9 download size and cancels without loading the viewer.`);
  const slider = stage.getByRole('slider', { name: 'Review movement', exact: true });
  for (const [name, rate] of [['0.5×', 0.5], ['1×', 1]]) {
    await stage.getByRole('group', { name: 'Playback speed', exact: true }).getByRole('button', { name, exact: true }).click();
    const state = await clipState(page, CARD);
    assert.deepEqual([state.rate, state.defaultRate], [rate, rate]);
  }
  let early;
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
    assert.ok(Math.abs(state.frame / (clip.frames - 1) - fraction) < 0.07, `${label}: the scrubber reaches the requested part of the technique`);
    assert.ok(Math.abs(state.time - (state.frame + 0.5) / clip.fps) <= 1 / clip.fps, `${label}: the picture follows the scrubber`);
    const cast = await checkStudyFrame(page, CARD, pair, 'fighter', state.frame);
    if (fraction === 0.2) {
      early = await canvasSample(cast, label + '-cast-start');
      assert.ok(Math.max(...early) - Math.min(...early) > 45, 'The personalized scene draws visible geometry');
    } else if (fraction === 0.9) {
      const finish = await canvasSample(cast, label + '-cast-finish');
      assert.ok(pictureDifference(early, finish) > 1, 'Scrubbing changes the rendered 3D pose');
    }
    await capture(`${label}-phase-${Math.round(fraction * 100)}`);
  }
  checks.push(`${label}: half and normal speed set their playback rates; the scrubber holds the film still at 20%, 50% and 90% of the technique.`);
}

async function phoneLayout(viewport) {
  const player = page.locator(CARD);
  const stage = techniqueStage(page, CARD);
  async function measure(size) {
    await page.locator(`${CARD}[data-size="${size}"]`).waitFor();
    await stage.scrollIntoViewIfNeeded();
    assert.equal(await fits(page), true, `${viewport.width}px ${size} viewport has no horizontal overflow`);
    const box = await stage.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1);
    const buttons = await stage.getByRole('button').all();
    // Play, three speeds, opening view and full 3D.
    assert.equal(buttons.length, 6);
    const heights = await Promise.all(buttons.map(async (button) => (await button.boundingBox()).height));
    assert.ok(heights.every((height) => height >= 44), `Every ${size} study button has a 44px tap target`);
    return { stage: box, heights };
  }
  // Compact phones show the size in the confirmation. Expanding the same
  // player exposes the size on the button and the full two-athlete legend.
  const compact = await measure('compact');
  assert.equal(await stage.locator('.unreal-clip-legend').isVisible(), false);
  await player.getByRole('button', { name: 'Expand', exact: true }).tap();
  const expanded = await measure('expanded');
  const fullView = stage.getByRole('button', { name: 'Full 3D · Unreal 5.9', exact: true });
  assert.ok((await fullView.innerText()).includes(`${VIEWER_MB} MB`), 'Show the download size without hover in the expanded player');
  const legend = checkLegend(await legendLines(page, CARD), `${viewport.width}px Straight Arm Lock legend`);
  await player.getByRole('button', { name: 'Compact', exact: true }).tap();
  await page.locator(`${CARD}[data-size="compact"]`).waitFor();
  layouts.push({ viewport, ...compact, expanded, legend });
}

async function confirmOpening(opener, action = 'Continue') {
  const before = modelRequests;
  await opener.click();
  const confirmation = page.locator('dialog.download-confirmation');
  await confirmation.waitFor();
  assert.ok((await confirmation.innerText()).includes(`${openingDownloadMB} MB`));
  assert.equal(modelRequests, before, 'The opening model waits for confirmation');
  await confirmation.getByRole('button', { name: action, exact: true }).click();
  await confirmation.waitFor({ state: 'detached' });
  if (action === 'Cancel') assert.equal(modelRequests, before, 'Cancel skips the download');
}

async function inspectOpening(scope, side, inspect) {
  const stage = techniqueStage(page, scope);
  const opener = stage.getByRole('button', { name: '3D opening view' });
  await confirmOpening(opener);
  const dialog = page.getByRole('dialog', { name: '3D opening view' });
  const model = dialog.locator(`.opening-orbit[data-performer="${side}"]`);
  await model.locator('canvas').waitFor();
  await page.waitForFunction(() => ['paused', 'playing', 'ended'].includes(document.querySelector('dialog .opening-orbit')?.dataset.playback), null, { timeout: 45000 });
  await dialog.locator('.opening-download-progress').waitFor({ state: 'hidden' });
  assert.ok(modelRequests > 0, 'Browser requested the opening model');
  const video = stage.locator('video');
  const stoppedAt = await video.evaluate((el) => el.paused ? el.currentTime : -1);
  assert.ok(stoppedAt >= 0, 'The film pauses when the 3D opening is displayed');
  await inspect(dialog, model);
  assert.equal(await video.evaluate((el) => el.currentTime), stoppedAt, 'The hidden film stays on the same frame');
  await dialog.getByRole('button', { name: 'Back to film' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await opener.evaluate((button) => button === document.activeElement), 'Closing restores focus to the 3D opening button');
  const returned = await video.evaluate((el) => el.currentTime);
  assert.ok(returned >= stoppedAt - 1 / FILM.fps, 'Returning to the film preserves the viewed time');
}

// Sample the browser screenshot, rather than reading a cleared WebGL buffer.
async function canvasSample(canvas, name) {
  const path = resolve(artifacts, `${name}.png`);
  const screenshot = await canvas.screenshot({ path });
  screenshots.push({ name, path });
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    const buffer = new OffscreenCanvas(64, 48).getContext('2d');
    buffer.drawImage(image, 0, 0, 64, 48);
    const pixels = buffer.getImageData(0, 0, 64, 48).data;
    const gray = [];
    for (let i = 0; i < pixels.length; i += 4) gray.push((pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3);
    return gray;
  }, screenshot.toString('base64'));
}

function pictureDifference(before, after) {
  return before.reduce((sum, value, index) => sum + Math.abs(value - after[index]), 0) / before.length;
}

async function orbitGesture(canvas, touch) {
  const { x, y, width, height } = await canvas.boundingBox();
  const from = x + width * 0.42, to = x + width * 0.68, row = y + height * 0.52;
  if (!touch) {
    await page.mouse.move(from, row);
    await page.mouse.down();
    await page.mouse.move(to, row, { steps: 6 });
    await page.mouse.up();
    return;
  }
  const session = await page.context().newCDPSession(page);
  try {
    for (let step = 0; step <= 6; step++) {
      await session.send('Input.dispatchTouchEvent', {
        type: step ? 'touchMove' : 'touchStart', touchPoints: [{ x: from + (to - from) * step / 6, y: row }],
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await session.detach();
  }
}

async function checkOrbitCamera(label, touch = false) {
  assert.equal(modelRequests, 0, 'The film loads without downloading the optional opening');
  await inspectOpening(CARD, 'fighter', async (dialog, model) => {
    const canvas = model.locator('canvas');
    // Use the same final pose on every device, as in checkArenaOpening.
    // The short animation can end between locating Pause and clicking it.
    await dialog.getByRole('button', { name: 'Replay opening' }).waitFor({ timeout: 20000 });
    assert.equal(await model.getAttribute('data-playback'), 'ended', 'The opening finished before comparing camera views');
    assert.ok(await fits(page), 'The orbit view fits its viewport');
    const original = await canvasSample(canvas, label + '-3d-opening');
    assert.ok(Math.max(...original) - Math.min(...original) > 45, 'The 3D view displays lit geometry');
    await orbitGesture(canvas, touch);
    const rotated = await canvasSample(canvas, label + '-3d-rotated');
    assert.ok(pictureDifference(original, rotated) > 1, 'Dragging changes the rendered perspective on the final pose');
    await dialog.getByRole('button', { name: 'Reset view' }).click();
    const reset = await canvasSample(canvas, label + '-3d-reset');
    assert.ok(pictureDifference(original, reset) < pictureDifference(original, rotated), 'Reset restores the original camera');
    if (!touch) {
      await canvas.focus();
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
      const keyboard = await canvasSample(canvas, label + '-3d-keyboard');
      assert.ok(pictureDifference(reset, keyboard) > 1, 'The arrow keys rotate the rendered perspective');
    }
  });
  checks.push(`${label}: the opening loads on demand, rotates by ${touch ? 'touch' : 'mouse and keyboard'}, and restores its camera.`);
}

async function checkOpeningRecovery() {
  const stage = techniqueStage(page, CARD);
  const opener = stage.getByRole('button', { name: '3D opening view' });
  const modal = page.getByRole('dialog', { name: '3D opening view' });
  await confirmOpening(opener, 'Cancel');
  assert.equal(await modal.isVisible(), false, 'Cancel returns to the film before loading');
  expectedMissingPath = OPENING_MODEL;
  // Hold both the model and a separate texture so the test can confirm
  // that canceling also releases the personalized scene's sibling requests.
  // Keep interception enabled until Cancel. Expiring the last route too early
  // lets Chromium resume the pending downloads during the progress checks.
  const held = url => [OPENING_MODEL, OPENING_TEXTURE].includes(url.pathname);
  await page.route(held, () => {});
  const pending = [OPENING_MODEL, OPENING_TEXTURE].map(path =>
    page.waitForRequest(request => new URL(request.url()).pathname === path));
  // Release one real mesh between readings while the larger opening stays stalled.
  const head = url => url.pathname === '/assets/unreal-athlete/animated-heads/dean.glb';
  const release = Promise.withResolvers();
  await page.route(head, route => release.promise.then(() => route.continue()), { times: 1 });
  await confirmOpening(opener);
  const requests = await Promise.all(pending);
  const readProgress = async previous => (await page.waitForFunction(before => {
    const panel = document.querySelector('.opening-orbit-dialog .opening-download-progress');
    const fraction = panel?.querySelector('progress')?.position;
    const loaded = Number(panel?.innerText.match(/([\d.]+)\s*MB downloaded/i)?.[1]);
    const left = Number(panel?.innerText.match(/([\d.]+)\s*MB left/i)?.[1]);
    return fraction > 0 && fraction < 1 && loaded > 0 && left > 0 &&
      (!before || (fraction > before.fraction && loaded > before.loaded && left < before.left)) &&
      { fraction, loaded, left };
  }, previous)).jsonValue();
  const bar = modal.locator('.opening-download-progress progress');
  await bar.waitFor();
  const initial = await readProgress(null);
  const arrived = page.waitForResponse(response => head(new URL(response.url())));
  release.resolve();
  await arrived;
  await readProgress(initial);
  await capture('opening-download-progress');
  assert.ok(await bar.isVisible(), 'The partially downloaded opening still shows progress');
  const stopped = Promise.all(requests.map(request => page.waitForEvent('requestfailed', item => item === request)));
  await modal.getByRole('button', { name: 'Cancel download' }).click();
  await modal.waitFor({ state: 'detached' });
  await stopped;
  await page.unroute(held);
  for (const request of requests) assert.match(request.failure().errorText, /ABORTED/);
  checks.push('The opening progress bar advances as downloaded MB rise and remaining MB fall. Cancel stops both pending requests.');
  assert.ok(await opener.evaluate(button => button === document.activeElement));
  await page.route('**' + OPENING_MODEL, (route) => route.fulfill({ status: 404, body: '' }), { times: 1 });
  await confirmOpening(opener);
  const dialog = page.getByRole('dialog', { name: '3D opening view' });
  await dialog.getByText(/3D view couldn.t load/).waitFor();
  await dialog.getByRole('button', { name: 'Back to film' }).click();
  await dialog.waitFor({ state: 'detached' });
  expectedMissingPath = null;
  const video = stage.locator('video');
  assert.equal(await video.evaluate(el => el.error?.code ?? null), null);
  // A slow capture can leave only a frame or two before Replay replaces
  // Pause. Use the real Training controls to give recovery a full run.
  await stage.getByRole('slider', { name: 'Review movement' }).press('Home');
  await page.waitForFunction(scope => {
    const film = document.querySelector(scope + ' video');
    return film?.paused && !film.seeking && film.currentTime < 1 / 24;
  }, CARD);
  await stage.getByRole('button', { name: '0.5×', exact: true }).click();
  await stage.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction(scope => {
    const film = document.querySelector(scope + ' video');
    return film && !film.paused && film.currentTime > .1;
  }, CARD);
  await stage.getByRole('button', { name: 'Pause', exact: true }).click();
  assert.ok(await video.evaluate(el => el.paused && !el.ended), 'Pause stops the recovered film before the end');
  await inspectOpening(CARD, 'fighter', async (view, model) => {
    assert.equal(await model.getAttribute('data-playback'), 'paused', 'Reduced motion starts paused');
    const first = await canvasSample(model.locator('canvas'), 'reduced-opening-still');
    // Software rendering can take longer than the opening itself. Advance
    // exactly 600 ms of animation while the real controls and mixer run.
    await page.clock.install();
    try {
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 250));
      const play = view.getByRole('button', { name: 'Play opening' });
      await play.click();
      await page.clock.runFor(600);
      assert.equal(await model.getAttribute('data-playback'), 'playing');
      await view.getByRole('button', { name: 'Pause opening' }).click();
      await play.waitFor();
      assert.equal(await model.getAttribute('data-playback'), 'paused', 'Pause stops the opening before it finishes');
    } finally {
      await page.clock.resume();
    }
    const advanced = await canvasSample(model.locator('canvas'), 'reduced-opening-advanced');
    assert.ok(pictureDifference(first, advanced) > 0.04, 'Playing advances the two rendered athletes');
  });
  checks.push('A missing 3D model gives a return to the film and a fresh attempt succeeds. Under reduced motion the opening starts paused and animates on Play.');
}

async function checkArenaOpening(side) {
  await inspectOpening(MAT, side, async (dialog, model) => {
    // The end of the opening is the same pose and camera in both outcomes.
    await dialog.getByRole('button', { name: 'Replay opening' }).waitFor({ timeout: 20000 });
    openingWinnerPictures[side] = await canvasSample(model.locator('canvas'), 'arena-' + side + '-3d-opening');
  });
}

async function opponentArena(base, unity, layout, fallback = false) {
  const expectedViews = fallback ? registeredViews : views;
  const start = getPositionForSide(createArenaState(move.starts[0]), 'opponent');
  assert.equal(start, 'mount-bottom');
  await page.goto(`${base}/${fallback ? '?studies=off' : ''}`);
  await page.getByRole('button', { name: 'Academy', exact: true }).click();
  page.on('dialog', (dialog) => dialog.accept());
  const headlines = [];
  for (let attempt = 1; attempt <= 150; attempt += 1) {
    const startButton = page.getByRole('button', { name: 'START', exact: true });
    if (await startButton.isVisible()) {
      await startButton.click();
    } else await page.locator('.arena-page-heading').getByRole('button', { name: 'Restart match' }).click();
    await playToMount(page, false);
    const choices = page.locator('.combat-moves .combat-group').first().locator('button:not([disabled])');
    await choices.first().waitFor();
    // From bottom mount the player cannot select a top-mount arm lock. Let the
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
    await checkArenaWin(page, { win, moveId: MOVE, views: expectedViews, unity, title: move.name });
    await verifyDecoded(MAT, expectedViews.opponent[0]);
    await checkWinner('opponent', 'Ryu Tanaka', headline, fallback);
    if (fallback) {
      await checkArenaPlayerFace('opponent');
    } else {
      await capture(`${layout}-arena-opponent-mounted-armbar`);
      if (layout === 'desktop') await checkArenaOpening('opponent');
    }
    return { attempts: attempt, start, headline };
  }
  assert.fail(`The real opponent did not win the Straight Arm Lock in 150 bottom-mount exchanges: ${JSON.stringify(headlines)}`);
}

async function checkWinner(side, name, headline, fallback = false) {
  const stage = techniqueStage(page, MAT);
  assert.ok(headline.includes(name), 'The result names the winning athlete');
  assert.ok((await stage.locator(`.unreal-clip-legend [data-side="${side}"]`).innerText()).includes(name), 'The film legend identifies the same athlete in the winning role');
  assert.ok((await stage.locator('video').getAttribute('aria-label')).includes(name), 'The video identifies the winning athlete to screen readers');
  const pair = await checkStudyViewer(page, MAT, `/armbar/?technique=straight-armlock-mount&performer=${side}`, { personalized: !fallback });
  if (fallback) {
    assert.equal(await stage.locator('.study-cast-canvas[data-ready="true"]').count(), 0);
    return;
  }
  assert.deepEqual(pair.map(look => look.split('.')[0]), ['aera', 'tuya']);
  assert.deepEqual(pair.map(look => look.split('.')[8]), ['b61f2b', '7d52ff']);
  await checkStudyFrame(page, MAT, pair, side);
  // The Academy has no slider. Seek the real video clock to inspect the live
  // canvas at the same instants as the face-track fallback below.
  const frame = side === 'fighter' ? 24 : 100;
  await stage.locator('video').evaluate(async (video, time) => {
    video.pause();
    const decoded = new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
    video.currentTime = time;
    await decoded;
  }, (frame + 0.5) / FILM.fps);
  await checkStudyFrame(page, MAT, pair, side, frame);
}

async function checkArenaPlayerFace(side) {
  const stage = techniqueStage(page, MAT);
  const frame = side === 'fighter' ? 24 : 100;
  const center = side === 'fighter' ? [572, 118] : [632, 465];
  await seekPausedFrame(stage, frame, FILM.fps);
  await assertPlayerPixels(stage, { face: 'aera', bodyTrack: 'film-' + side, frame, center, radius: 145 });
}

async function verifyStudyFallback() {
  const stage = techniqueStage(page, CARD);
  const canvas = stage.locator('.study-cast-canvas');
  const tracks = [];
  const recordTrack = request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/assets/clip-face-tracks/')) tracks.push(path);
  };
  page.on('request', recordTrack);
  await canvas.dispatchEvent('webglcontextlost');
  await canvas.waitFor({ state: 'detached' });
  await verifyDecoded(CARD, views.fighter[0]);
  assert.ok(await stage.locator('video').isVisible());
  const tint = stage.locator('canvas.technique-face-canvas');
  await tint.waitFor({ state: 'visible' });
  for (const frame of [24, 160]) {
    await seekPausedFrame(stage, frame, FILM.fps);
    await stage.locator(`canvas.technique-face-canvas[data-frame="${frame}"]`).waitFor();
    const runs = await clothRuns('straight-armlock-mount-fighter', frame);
    const { changed, offSkin, belt, haloErrors } = await tint.evaluate((canvas, runs) => {
      const video = canvas.closest('.unreal-clip-viewport').querySelector('video');
      const { width, height } = canvas;
      const raw = document.createElement('canvas');
      raw.width = width;
      raw.height = height;
      const ctx = raw.getContext('2d', { alpha: false, willReadFrequently: true });
      ctx.drawImage(video, 0, 0, width, height);
      const before = ctx.getImageData(0, 0, width, height).data;
      const after = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      const cloth = new Uint8Array(width * height);
      for (const [x, y, count] of runs) {
        for (let r = Math.max(0, y-4); r <= Math.min(height-1, y+4); r++) {
          cloth.fill(2, r * width + Math.max(0, x-4), r * width + Math.min(width, x+count+4));
        }
      }
      for (const [x, y, count] of runs) cloth.fill(1, y * width + x, y * width + x + count);
      const violet = (pixels, i) => Math.min(pixels[i], pixels[i+2]) - pixels[i+1];
      const luma = (pixels, i) => .3 * pixels[i] + .59 * pixels[i+1] + .11 * pixels[i+2];
      let changed = 0, offSkin = 0, belt = 0, haloErrors = 0;
      for (let i = 0; i < before.length; i += 4) {
        if (cloth[i / 4] === 2 && violet(before,i) >= 5) {
          if (violet(after,i) >= 5 || Math.abs(luma(before,i) - luma(after,i)) > 2) haloErrors++;
          continue;
        }
        if (Math.abs(before[i] - after[i]) < 8) continue;
        if (cloth[i / 4] === 1) { belt++; continue; }
        changed++;
        if (before[i] <= before[i+1] || before[i] <= before[i+2]) offSkin++;
      }
      return { changed, offSkin, belt, haloErrors };
    }, runs);
    assert.ok(belt > 0, 'The registered belt follows the fighter at frame ' + frame);
    assert.ok(changed > 100, 'The selected skin tone changes visible pixels at frame ' + frame);
    assert.equal(haloErrors, 0, 'Restoring the gi edge removes the recorded purple while preserving brightness');
    assert.equal(offSkin, 0, 'The rest of the gi and mat retain their recorded colors');
  }
  page.off('request', recordTrack);
  assert.deepEqual(tracks, ['/assets/clip-face-tracks/skin-study-straight-armlock-mount-fighter.png']);
  checks.push('Losing WebGL keeps the mounted film and follows its skin mask without loading legacy face plates.');
}

async function verifyFailureFallback(base) {
  const requested = [];
  const target = views.fighter[0].video;
  expectedMissingPath = target;
  await page.route(url => url.pathname === target, (route) => route.fulfill({ status: 404, body: 'Missing film for the fallback check' }));
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await page.goto(`${base}/`);
  await page.getByRole('button', { name: 'Training', exact: true }).click();
  await openTrainingTechnique(page, move);
  await page.getByRole('heading', { name: /^Position reference$/i }).waitFor();
  assert.ok(requested.includes(target));
  assert.equal(await techniqueStage(page, CARD).count(), 0);
  const fallback = page.locator(`${CARD} .grappling-snapshot-stage[data-ready="ready"][data-picture="classic"][data-position="mount"]`);
  await fallback.locator('canvas.snapshot-canvas.is-ready').waitFor();
  assert.equal(await fallback.locator('.snapshot-position > span').textContent(), move.name);
  assert.equal(await page.locator(`${CARD} .unity-stage, ${CARD} .unreal-clip-stage`).count(), 0);
  assert.ok(!requested.some((path) => path.includes('/unreal-clips/straight_armlock_mount/')
    || path.includes('/unreal-films/straight-armlock/') || path === views.opponent[0].video), 'No other clip stands in for a film that cannot play');
  checks.push('A film that cannot load returns the Training card to its position reference, and no other clip is borrowed.');
}

try {
  // Fail early when the actual media has not arrived. Never create stand-ins.
  assert.equal(techniqueClipReady(MOVE, gameplayClipViews), true, 'Build with the two published films before running this suite');
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  report.base = base;
  await verifyMedia(base);
  browser = runner.closingIdleFirst(await chromium.launch({
    headless: true, args: ['--enable-unsafe-swiftshader'],
    ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}),
    ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}),
  }));
  report.browserVersion = browser.version();

  // Training: the whole film plays to its last frame, replays, slows down and scrubs.
  let context = await open();
  await checkTraining(page, { base, moveId: MOVE, views: views.fighter, unity: watchUnity(page), capture, checks, beforeMark: settleDefaultTrainingPreview, heading: HEADING });
  await studyControls('desktop');
  await checkOrbitCamera('desktop');
  await verifyStudyFallback();
  await context.close();
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 740 }]) {
    context = await open({ viewport, isMobile: true, hasTouch: true });
    await checkTraining(page, { base, moveId: MOVE, views: views.fighter, unity: watchUnity(page), capture: (name) => capture(`${viewport.width}-${name}`), checks, beforeMark: settleDefaultTrainingPreview, heading: HEADING });
    await studyControls(`phone-${viewport.width}`, true);
    await phoneLayout(viewport);
    if (viewport.width === 390) await checkOrbitCamera('phone', true);
    await context.close();
  }
  context = await open({ reducedMotion: 'reduce' });
  await checkTrainingReducedMotion(page, { base, moveId: MOVE, views: views.fighter, checks });
  await capture('training-reduced-motion-after-play');
  await checkOpeningRecovery();
  await context.close();

  // Academy: the winner's own film, from its first frame, for the player and for the rival.
  report.arena = {};
  for (const [layout, options] of [['desktop', {}], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
    context = await open(options, 'fighter');
    const unity = watchUnity(page);
    const fighter = await playArena(page, {
      base, moveId: MOVE, unity, setup: page => playToMount(page, true), want: (seen) => seen.fighter >= 2,
      onWin: async (win) => {
        await checkArenaWin(page, { win, moveId: MOVE, views, unity, title: move.name });
        await verifyDecoded(MAT, views[win.performer][0]);
        await checkWinner(win.performer, win.performer === 'fighter' ? 'Armbar Review' : 'Ryu Tanaka', win.headline);
        await capture(`${layout}-arena-${win.performer}-mounted-armbar-${win.count}`);
        if (layout === 'desktop' && win.performer === 'fighter' && win.count === 1) {
          await checkArenaOpening('fighter');
        }
      },
    });
    await context.close();
    context = await open(options, 'opponent');
    const opponent = await opponentArena(base, watchUnity(page), layout);
    await context.close();
    // Preserve the exact registered-face pixel comparisons on both original
    // takes. Reuse the original roster, fixtures and real scoring rules.
    context = await open(options, 'fighter', true);
    const fallbackUnity = watchUnity(page);
    const fallbackFighter = await playArena(page, {
      base, search: '?studies=off', moveId: MOVE, unity: fallbackUnity, setup: page => playToMount(page, true), want: seen => seen.fighter >= 1,
      onWin: async win => {
        if (win.performer !== 'fighter') return;
        await checkArenaWin(page, { win, moveId: MOVE, views: registeredViews, unity: fallbackUnity, title: move.name });
        await verifyDecoded(MAT, registeredViews.fighter[0]);
        await checkWinner('fighter', 'Armbar Review', win.headline, true);
        await checkArenaPlayerFace('fighter');
      },
    });
    await context.close();
    context = await open(options, 'opponent', true);
    const fallbackOpponent = await opponentArena(base, watchUnity(page), layout, true);
    await context.close();
    report.arena[layout] = { fighter, opponent, fallbackFighter, fallbackOpponent };
  }
  checks.push('Both desktop and phone Academy show the full frame on two separate fighter wins and a rival win. Each playback starts from its first frame.');
  checks.push('Both winner assignments use the saved 3D cast and their own jackets. With studies disabled both original films preserve the registered player face.');
  assert.ok(pictureDifference(openingWinnerPictures.fighter, openingWinnerPictures.opponent) > 1, 'Switching the winner changes the rendered athletes at the identical pose');
  checks.push('The Academy opens the 3D scene for either winner, displays their different uniform assignments at the same pose, and returns to their film.');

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
