// Verifies the pre-rendered Unreal clips in the built site in a real browser.
// The stance: the Academy shows the standing-stance clip while both athletes are
// on their feet with no technique to play (a match that starts on the feet first
// plays the match greeting in its place, and the clip is back after it), it
// plays, loops, pauses and changes camera, people who ask for reduced motion
// start paused, a clip that cannot load gives way to the usual picture, and the
// page fits phones.
// Techniques switch themselves on: every curriculum technique that has a
// published clip for every performer it needs (techniqueClipReady: both, or the
// fighter alone for a technique the rival never performs from its clip start)
// is checked in Training and in a player's Academy win against the real files,
// with its poster compared to frame 0. The one owner-published draft is checked
// apart: Training and the player's Academy win play it, with no Front view and
// its poster not compared to frame 0, and a rival's win shows the Unity stage.
// The default site uses a Position Lab illustration whenever there is no
// fitted study. Explicit previews retain the Leg Hook clip and engine routes.
// It checks video files played by the browser. It does not run Unreal or any
// stream.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { positionPose } from '../src/arena/continuity.js';
import { createArenaState, getArenaSnapshot, resolveArenaOutcome } from '../src/arena/outcome.js';
import { techniqueReference } from '../src/arena/techniqueReference.js';
import { resolveUnityMove } from '../src/unity/bridge.js';
import { findUnrealClip, unrealClipViews } from '../src/unreal/techniqueClips.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import legHookTakedownTrainingClip from '../src/unreal/legHookTakedownTrainingClip.js';
import { isOwnerPublishedDraft, techniqueClipReady } from '../src/unreal/techniquePicture.js';
import { CARD, MAT, TECHNIQUE_IDS, arenaStart, checkArenaWin, checkStudyFrame, checkStudyViewer, checkTraining, curriculumMove, inTraining, openTrainingTechnique, playArena, techniqueStage, watchUnity } from './unreal_technique_checks.mjs';
import { runnerNetwork } from './runner_network.mjs';
import { seedRivalStance, stanceStage, waitForMovingStance, watchStandingLoop } from './standing_animation_browser.mjs';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'unreal-clip-stage');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], expectedConsoleErrors = [], failedResponses = [], layouts = [], playback = [];
const runner = runnerNetwork('unreal-clip-stage');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'Pre-rendered video files (stance loops, and any published technique clips) played in desktop Chromium, with phone viewport emulation. No Unreal runtime, stream or physical device.' };
const SIDE = arenaPlaybackClip(findUnrealClip('standing_stance', 'fighter', 'side'));
const FRONT = arenaPlaybackClip(findUnrealClip('standing_stance', 'fighter', 'front'));
const isClipMedia = url => url.pathname.startsWith('/assets/') && (url.pathname.endsWith('.mp4') || url.pathname.includes('/stance-motion/'));
let browser, server, page, quietUnity = false;

async function staticSite() {
  await stat(resolve(root, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
      const body = await readFile(file);
      const headers = { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
      // Byte ranges, as the real host serves them: a browser can only seek in
      // a video whose server answers them (the technique scrubber does).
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
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  runner.serving(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function open(options, { abortClips = false, arena } = {}) {
  const context = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: 'no-preference', ...options });
  await enableFullCurriculum(context, { arena });
  if (!quietUnity) await seedRivalStance(context);
  page = await context.newPage();
  // Chromium can deliver an aborted request's console message after Retry is enabled.
  const abortedRequests = new Map();
  if (abortClips) await page.route(isClipMedia, route => {
    const url = route.request().url();
    abortedRequests.set(url, (abortedRequests.get(url) ?? 0) + 1);
    return route.abort('blockedbyclient');
  });
  // The technique steps below look at which stage shows, not at Unity itself,
  // so Unity's build manifest answers 404 there and WebGL never starts.
  const unityOff = quietUnity;
  if (unityOff) await page.route('**/unity/build-manifest.json', (route) => route.fulfill({ status: 404, body: 'Unity is not started by this step' }));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const entry = { text: message.text(), location: message.location() };
    if (runner.take(entry)) return;
    const url = entry.location.url;
    const count = abortedRequests.get(url) ?? 0;
    if (count && /^Failed to load resource: net::ERR_BLOCKED_BY_CLIENT(?:\.Inspector)?$/.test(entry.text)) {
      abortedRequests.set(url, count - 1);
      expectedConsoleErrors.push(entry);
      return;
    }
    (unityOff && /unity|build-manifest/i.test(`${entry.text} ${url}`) ? expectedConsoleErrors : consoleErrors).push(entry);
  });
  page.on('response', (response) => {
    if (response.status() < 400 || (unityOff && new URL(response.url()).pathname === '/unity/build-manifest.json')) return;
    failedResponses.push({ url: response.url(), status: response.status() });
  });
  return context;
}

// A context for the Academy: a returning player who has learned `move` and the
// four techniques Unity animates, with the matches behind them that it takes
// to win with a white-belt starter now and then. Math.random is seeded so the
// run repeats.
async function seededFight(move, options = { viewport: { width: 1440, height: 900 } }) {
  // Both sides need to win with each starter. Offer that starter to both
  // athletes instead of waiting for the rival to pick it from the full roster.
  const fight = await open(options, { arena: move.type === 'basic' ? [move.id] : undefined });
  const progress = { 'double-leg-takedown': 50, 'rear-naked-choke': 50, 'triangle-choke': 50, 'trap-roll-escape': 50, [move.id]: 50 };
  await fight.addInitScript(({ key, value }) => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem(key, value); } }, {
    key: 'jiuquest:v1', value: JSON.stringify({ selectedFighterId: 'clipper',
      fighters: [{ id: 'clipper', name: 'Clipper', matches: 1000, progress, watchedTechniques: Object.keys(progress) }] }),
  });
  await fight.addInitScript(() => {
    let state = 20261113;
    Math.random = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = Math.imul(state ^ (state >>> 15), state | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  });
  return fight;
}

const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function illustratedTechnique(scope, move, winner = 'fighter') {
  const start = createArenaState(move.starts[0], winner);
  const reference = techniqueReference(move.id, winner, start);
  const expected = getArenaSnapshot(reference);
  const seated = positionPose(reference)?.seated;
  const picture = seated ? 'reference' : 'classic';
  const stage = page.locator(`${scope} .grappling-snapshot-stage[data-picture="${picture}"][data-ready="ready"]`);
  await stage.waitFor({ timeout: 15000 });
  const label = move.name + ' (' + winner + ')';
  const caption = stage.locator('.snapshot-position');
  if (seated) {
    const image = stage.getByRole('img', { name: 'A seated fighter faces a standing opponent in open guard.' });
    assert.equal(await image.getAttribute('src'), '/assets/arena/seated-guard.webp', label);
    assert.ok(await image.evaluate(el => el.complete && el.naturalWidth > 0 && el.naturalHeight > 0), label);
    assert.equal(await caption.locator('span').textContent(), expected.label, label);
    assert.equal(await caption.locator('small').textContent(), 'Seated guard · position reference', label);
  } else {
    const canvas = stage.locator('canvas.snapshot-canvas.is-ready');
    assert.equal(await caption.locator('span').textContent(), move.name, label);
    assert.equal(await caption.locator('small').textContent(), 'Position reference · ' + expected.label, label);
    assert.ok((await canvas.getAttribute('aria-label')).startsWith('Position reference for ' + move.name + '.'), label);
    assert.deepEqual(await canvas.evaluate(el => [el.width, el.height]), [1536, 1024], label);
  }
  assert.equal(await stage.getAttribute('data-position'), expected.key, label);
  assert.equal(await stage.getAttribute('data-top-side'), expected.topSide ?? 'neutral', label);
  assert.equal(await stage.getAttribute('data-control-side'), expected.controlSide ?? 'neutral', label);
  assert.equal(await page.locator(scope).locator('.unreal-clip-stage, .unity-stage, video, [aria-label="Standing view"]').count(), 0, label);
  if (scope === CARD) {
    assert.equal(await page.locator(`${CARD} .training-animation-head h3`).textContent(), 'Position reference', label);
    if (move.id === 'leg-hook-takedown') assert.equal(await stage.getAttribute('data-position'), 'standing');
  }
}

async function settledArenaPosition(move, winner) {
  if (move.id === 'protect-position') {
    assert.equal(await page.locator('.arena-outcome').getAttribute('data-end-position'), 'standing');
    await page.locator(`${MAT} ${stanceStage}[data-setting="indoor-dojo"] canvas[data-ready="true"]`).first().waitFor();
    assert.equal(await page.locator(`${MAT} .grappling-snapshot-stage`).count(), 0);
    return;
  }
  const strike = { 'basic-punch': 'right-rib-punch', 'basic-kick': 'front-kick' }[move.id];
  if (strike) {
    const film = techniqueStage(page, MAT);
    await film.locator('canvas.study-cast-canvas[data-ready="true"][data-setting="indoor-dojo"]').waitFor();
    assert.equal(await film.getAttribute('data-performer'), winner);
    assert.equal(await film.getAttribute('data-move'), unrealClipMoveId(move.id));
    const video = new URL(await film.locator('video').getAttribute('src'), page.url());
    assert.equal(video.pathname, `/assets/unreal-studies/${strike}-${winner}.mp4`);
    assert.equal(await page.locator('.arena-outcome').getAttribute('data-end-position'), 'standing');
    assert.equal(await page.locator(MAT + ' .unity-stage').count(), 0);
    return;
  }
  const start = createArenaState(move.starts[0], winner);
  const expected = getArenaSnapshot(resolveArenaOutcome(start, move, winner));
  const stage = page.locator(`${MAT} .grappling-snapshot-stage[data-ready="ready"]`);
  await stage.waitFor({ timeout: 15000 });
  const label = move.name + ' (' + winner + ')';
  assert.equal(await stage.locator('.snapshot-position > span').textContent(), expected.label, label);
  assert.equal(await stage.getAttribute('data-position'), expected.key, label);
  assert.equal(await stage.getAttribute('data-top-side'), expected.topSide ?? 'neutral', label);
  assert.equal(await stage.getAttribute('data-control-side'), expected.controlSide ?? 'neutral', label);
  assert.equal(await page.locator(MAT).locator('.unreal-clip-stage, .unity-stage, video').count(), 0, label);
}
const nav = async (name) => { await page.getByRole('button', { name, exact: true }).click(); };
// The stance clip. A technique clip is the same component with data-kind="technique".
const stage = () => page.locator('.mat-window .unreal-clip-stage[data-kind="stance"]');
const canvas = () => stage().locator('canvas[data-ready="true"]');
const watch = () => canvas().evaluate(element => ({
  frame:Number(element.dataset.frame), size:[element.width,element.height],
  kind:element.closest('section').dataset.kind, camera:element.closest('section').dataset.camera,
}));
const box = async (locator) => { const found = await locator.boundingBox(); return { x: found.x, y: found.y, width: found.width, height: found.height, right: found.x + found.width, bottom: found.y + found.height }; };

async function capture(name) {
  const file = resolve(artifacts, `${name}.png`);
  const data = await page.screenshot({ path: file });
  images.push({ name, path: file, bytes: data.length });
}

// The clip is on screen, decoded at its real size, and moving.
async function playing(clip, label) {
  await waitForMovingStance(page,clip);
  const state = await watch();
  assert.deepEqual([state.kind,state.camera], ['stance',clip.camera]);
  assert.ok(state.size.every(size=>size>0) && state.frame>=0 && state.frame<clip.frames);
  assert.equal(await stage().locator('video, audio').count(),0,'the personalized view renders silently on the canvas');
  playback.push({ label, ...state });
  return state;
}

try {
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  // ---- Published fallback animation and its media-error recovery ----
  const desktop = await open({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${base}/?stancePlayer=legacy`);
  report.canPlayH264 = await page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028"') !== '');
  assert.equal(report.canPlayH264, true, 'This browser cannot play H.264, so the clip cannot be checked here');
  await nav('Academy');
  await stage().waitFor();
  assert.deepEqual([await stage().getAttribute('data-move'), await stage().getAttribute('data-camera')], ['standing_stance', 'side']);
  assert.match(await stage().getAttribute('aria-label'), /[Ss]tanding stance/);
  await playing(SIDE, 'side');
  // A 1.8 second loop: within a few seconds the clock must have gone back to the start.
  await watchStandingLoop(page,SIDE);
  assert.equal(await page.locator('.mat-window .grappling-snapshot-stage, .mat-window .unity-stage').count(), 0, 'the clip replaces the settled-position picture while it shows');
  checks.push('The Academy opens on a silent canvas that paints both fighters and wraps from the end of the standing animation to its beginning.');

  const legend = await stage().locator('.unreal-clip-legend').innerText();
  const [fighterName, opponentName] = await page.locator('.arena-top .fighter-card strong').allTextContents();
  assert.ok(legend.includes(fighterName) && legend.includes(opponentName), legend);
  assert.doesNotMatch(legend,/fixed in this clip/i);
  checks.push('The legend identifies both saved fighters.');

  // Wide stage: the labels and controls occupy their own column beside the mat.
  const [stageBox, pictureBox] = [await box(stage()), await box(stage().locator('.unreal-clip-viewport'))];
  assert.ok(Math.abs(stageBox.height - pictureBox.height) <= 1, 'on a wide stage nothing adds to the picture\'s height');
  assert.ok(Math.abs(pictureBox.width / pictureBox.height - 2) < 0.02, 'the wide picture is trimmed to two to one');
  for (const part of ['.unreal-clip-heading', '.unreal-clip-controls', '.unreal-clip-legend']) {
    const partBox = await box(stage().locator(part));
    assert.ok(partBox.x >= pictureBox.right - 1 && partBox.right <= stageBox.right + 1 && partBox.y >= stageBox.y - 1 && partBox.bottom <= stageBox.bottom + 1, `${part} sits beside the picture`);
  }
  const start = await box(page.getByRole('button', { name: 'START', exact: true }));
  assert.ok(start.bottom <= 900, `START is visible without scrolling (${Math.round(start.bottom)})`);
  layouts.push({ viewport: page.viewportSize(), stage: stageBox, picture: pictureBox, standingStartBottom: start.bottom });
  await capture('desktop-arena-side');

  // Camera and pause.
  const cameras = page.getByRole('group', { name: 'Camera view', exact: true });
  assert.deepEqual(await cameras.getByRole('button').allInnerTexts(), ['Side', 'Front']);
  assert.deepEqual([await cameras.getByRole('button', { name: 'Side' }).getAttribute('aria-pressed'), await cameras.getByRole('button', { name: 'Front' }).getAttribute('aria-pressed')], ['true', 'false']);
  await cameras.getByRole('button', { name: 'Front' }).click();
  await playing(FRONT, 'front');
  assert.equal(await stage().getAttribute('data-camera'), 'front');
  assert.equal(await cameras.getByRole('button', { name: 'Front' }).getAttribute('aria-pressed'), 'true');
  await capture('desktop-arena-front');
  await stage().getByRole('button', { name: 'Pause', exact: true }).focus(); await page.keyboard.press('Enter');
  await stage().getByRole('button',{name:'Play',exact:true}).waitFor();
  const held = (await watch()).frame;
  await page.waitForTimeout(400);
  assert.equal((await watch()).frame, held, 'a paused stance does not move');
  await stage().getByRole('button', { name: 'Play', exact: true }).click();
  await playing(FRONT, 'front after play');
  await cameras.getByRole('button', { name: 'Side' }).click();
  await playing(SIDE, 'side again');
  checks.push('Side and Front switch the clip, and Pause and Play work by keyboard and pointer.');
  await desktop.close();

  // ---- A match: a tackle takes the fighters to guard, a tie or defense keeps them standing ----
  const match = await open({ viewport: { width: 1440, height: 900 } }, { arena: ['basic-tackle'] });
  await page.goto(`${base}/?engine=snapshot&stancePlayer=legacy`);
  await nav('Academy');
  await playing(SIDE, 'position snapshots renderer');
  await page.getByRole('button', { name: 'START', exact: true }).click();
  // A match that starts on the feet opens with the published match greeting in the stance
  // clip's place (tools/test_match_moments.mjs checks it). The player watches it to its end,
  // and the stance clip is back, playing as before.
  const greeting = page.locator('.mat-window .unreal-clip-stage[data-kind="moment"][data-move="match_greeting"]');
  await greeting.waitFor();
  assert.equal(await stage().count(), 0, 'the greeting is in the stance clip\'s place');
  await greeting.waitFor({ state: 'detached', timeout: 30000 });
  await playing(SIDE, 'after the match greeting');
  await page.locator('.combat-moves button[data-move-id="basic-tackle"]').click();
  await page.locator('.sequence-panel .order-stack').waitFor();
  assert.equal(await stage().count(), 1, 'the stance stays while the sequence is arranged');
  await page.getByRole('button', { name: 'Submit sequence', exact: true }).click();
  await page.locator('.arena-outcome').waitFor();
  assert.equal(await page.locator('.mat-window .unreal-clip-stage[data-kind="technique"]').count(), 0, '?engine=snapshot turns technique clips off');
  const destination = await page.locator('.arena-outcome').getAttribute('data-end-position');
  const settled = destination === 'standing' ? canvas() : page.locator('.mat-window .grappling-snapshot-stage[data-position="guard"][data-picture="classic"][data-ready="ready"]');
  await settled.waitFor();
  assert.equal(await stage().count(), destination === 'standing' ? 1 : 0);
  // Reload keeps the settled picture until the player ends the match.
  await page.reload();
  assert.equal(await page.locator('.arena-outcome').getAttribute('data-end-position'), destination);
  await settled.waitFor();
  assert.equal(await greeting.count(), 0, 'a resumed match skips the greeting');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'End match', exact: true }).click();
  await stage().waitFor();
  assert.equal(await page.locator('.combat-actions').getByRole('button').count(), 1);
  await page.getByRole('button', { name: 'START', exact: true }).click();
  await greeting.waitFor();
  checks.push('A fresh match opens with a standing greeting. The stance stays through the first sequence, then gives way to the settled position.');
  await match.close();

  // ---- Reduced motion: paused until asked ----
  const calm = await open({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await page.goto(`${base}/?engine=snapshot&stancePlayer=legacy`);
  await nav('Academy');
  await stage().waitFor();
  await canvas().waitFor();
  await page.waitForTimeout(600);
  const still = await watch();
  assert.deepEqual([await stage().getByRole('button',{name:'Play',exact:true}).count(), still.frame], [1, 0], 'reduced motion holds the personalized first frame');
  await stage().getByRole('button', { name: 'Play', exact: true }).click();
  await playing(SIDE, 'reduced motion after Play');
  checks.push('Reduced motion holds the saved pair at frame zero until Play is pressed.');
  await calm.close();

  // ---- A clip that cannot load ----
  const broken = await open({ viewport: { width: 1440, height: 900 } }, { abortClips: true });
  await page.goto(`${base}/?engine=snapshot&stancePlayer=legacy`);
  await nav('Academy');
  await page.locator('.mat-window .grappling-snapshot-stage[data-position="standing"][data-picture="classic"][data-ready="ready"]').waitFor();
  assert.equal(await stage().count(), 0, 'a clip that cannot load gives way to the illustration');
  assert.match(await page.locator('.snapshot-position').innerText(), /Standing/);
  await page.getByRole('button', { name: 'START', exact: true }).click();
  assert.equal(await page.locator('.combat-moves .combat-group button:not([disabled])').count() > 0, true, 'the match still starts');
  const retry = page.getByRole('button',{name:'Retry stance animation',exact:true});
  await retry.waitFor();
  await page.unroute(isClipMedia);
  await retry.click();
  await waitForMovingStance(page,SIDE);
  checks.push('A failed animation leaves the match playable. Retry restores the chosen pair after its media is available.');
  await broken.close();

  // ---- Phones ----
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true });
    await page.goto(`${base}/?stancePlayer=legacy`);
    await nav('Academy');
    await playing(SIDE, `${viewport.width}px`);
    assert.equal(await fits(), true, `${viewport.width}-pixel Academy must not scroll sideways`);
    const [stageBox, pictureBox] = [await box(stage()), await box(stage().locator('.unreal-clip-viewport'))];
    assert.ok(stageBox.width >= viewport.width - 48, `the stage uses the phone's width (${Math.round(stageBox.width)})`);
    assert.ok(Math.abs(pictureBox.width / pictureBox.height - 16 / 9) < 0.02, 'a narrow stage shows the whole picture');
    const controls = await box(stage().locator('.unreal-clip-controls'));
    assert.ok(controls.x >= pictureBox.right - 1 && controls.right <= stageBox.right + 1, 'controls stay beside the picture');
    assert.equal(await stage().locator('.unreal-clip-heading:visible, .unreal-clip-legend:visible').count(), 0, 'narrow mats hide the heading and legend');
    for (const button of await stage().getByRole('button').all()) assert.ok((await button.boundingBox()).height >= 44, 'controls are easy to tap');
    await page.getByRole('group', { name: 'Camera view', exact: true }).getByRole('button', { name: 'Front' }).tap();
    await playing(FRONT, `${viewport.width}px front`);
    assert.equal(await fits(), true);
    layouts.push({ viewport, stage: stageBox, picture: pictureBox });
    await stage().scrollIntoViewIfNeeded();
    await capture(`phone-${viewport.width}`);
    await phone.close();
  }
  checks.push('At 390 and 320 pixels controls stay alongside the stance and nothing scrolls sideways.');

  // ---- Techniques: each one switches itself on once every performer it needs has clips ----
  // Every curriculum technique has a clip id, so any of them can be ready.
  const ready = TECHNIQUE_IDS.filter((moveId) => techniqueClipReady(moveId, unrealClipViews));
  // A technique shown as one film of the whole technique (src/unreal/gameplayClips.js).
  // tools/test_mounted_armbar_clip.mjs checks its playback, study controls and Academy wins.
  const films = TECHNIQUE_IDS.filter((moveId) => gameplayClipViews(moveId).some((clip) => clip.kind === 'film'));
  const ownerDrafts = TECHNIQUE_IDS.filter((moveId) => unrealClipViews(moveId, 'fighter').some(isOwnerPublishedDraft));
  const trainingOnly = legHookTakedownTrainingClip.moveId;
  const waiting = TECHNIQUE_IDS.filter((moveId) => moveId !== trainingOnly && !ready.includes(moveId) && !ownerDrafts.includes(moveId) && !films.includes(moveId));
  report.techniqueClips = { ready, ownerDrafts, trainingOnly, films, waiting };
  quietUnity = true;
  const preview = '?studies=off';
  const lessonPreview = await open({ viewport: { width: 1440, height: 900 } });
  await checkTraining(page, { base, search: preview, moveId: trainingOnly, views: [legHookTakedownTrainingClip], unity: watchUnity(page), capture, checks });
  await lessonPreview.close();

  const lesson = await open({ viewport: { width: 1440, height: 900 } });
  const normalUnity = watchUnity(page);
  await page.goto(`${base}/`);
  await nav('Training');
  const illustrations = TECHNIQUE_IDS.filter(id => !films.includes(id)).map(curriculumMove);
  for (const move of illustrations.filter(inTraining)) {
    await openTrainingTechnique(page, move);
    await illustratedTechnique(CARD, move);
  }
  assert.equal(new URL(page.url()).search, '');
  assert.deepEqual(normalUnity.since(0), [], 'The default Training references need no Unity assets');
  checks.push('Every Training lesson without a fitted study displays its Position Lab illustration.');
  for (const moveId of films) {
    assert.ok(techniqueClipReady(moveId, gameplayClipViews), `Both winners must be available for ${moveId}`);
    await openTrainingTechnique(page, curriculumMove(moveId));
    const player = techniqueStage(page, CARD);
    await player.locator('video').waitFor();
    assert.equal(await player.getAttribute('data-move'), moveId);
    assert.equal(await player.getAttribute('data-camera'), 'film');
    const src = new URL(await player.locator('video').getAttribute('src'), page.url());
    assert.equal(src.pathname, gameplayClipViews(moveId)[0].video);
    assert.match(src.searchParams.get('v'), /^[a-f0-9]{16}$/, 'The film refreshes when the gi changes');
    const viewer = moveId === 'straight_armlock_mount' ? '/armbar/' : `/armbar/?technique=${curriculumMove(moveId).id}&performer=fighter`;
    const pair = await checkStudyViewer(page, CARD, viewer);
    if (moveId === 'guillotine_choke') {
      await player.scrollIntoViewIfNeeded();
      await checkStudyFrame(page, CARD, pair, 'fighter');
    }
    assert.equal(await page.locator(`${CARD} .training-animation-head h3`).textContent(), 'Full technique');
  }
  await lesson.close();

  // Cover a scored Training technique and all starters offered only in Academy.
  for (const move of illustrations.filter(move => move.id === 'establish-clinch' || !inTraining(move))) {
    const fight = await seededFight(move);
    const unity = watchUnity(page);
    await playArena(page, {
      base, moveId: unrealClipMoveId(move.id), unity,
      want: seen => seen.fighter >= 1 && seen.opponent >= 1,
      playerTries: seen => !inTraining(move) || seen.fighter < 1,
      onWin: async win => {
        const exchange = page.getByRole('button', { name: 'Final exchange', exact: true });
        if (await exchange.isVisible() && await exchange.getAttribute('aria-pressed') === 'false') await exchange.click();
        await settledArenaPosition(move, win.performer);
        assert.deepEqual(unity.since(win.unityMark), [], win.headline);
      },
    });
    assert.equal(new URL(page.url()).search, '');
    await fight.close();
    console.log('Academy playback passed for both winners:', move.id);
    checks.push(move.name + ' shows the resulting position for either winner on the default Academy route.');
  }
  for (const moveId of ready) {
    const views = { fighter: unrealClipViews(moveId, 'fighter'), opponent: unrealClipViews(moveId, 'opponent') };
    const move = curriculumMove(moveId);
    const title = move.name;
    // The poster of a clip that plays once is its first frame.
    const posters = await open({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/`);
    for (const clip of [...views.fighter, ...views.opponent]) {
      const difference = await page.evaluate(async ({ video: src, poster: posterSrc }) => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 90 });
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const pixels = (source) => { context.drawImage(source, 0, 0, 160, 90); return context.getImageData(0, 0, 160, 90).data; };
        const element = Object.assign(document.createElement('video'), { src, muted: true, preload: 'auto' });
        await new Promise((done, fail) => { element.addEventListener('loadeddata', done, { once: true }); element.addEventListener('error', fail, { once: true }); });
        if (element.currentTime !== 0) { element.currentTime = 0; await new Promise((done) => element.addEventListener('seeked', done, { once: true })); }
        const frame = pixels(element);
        const image = new Image(); image.src = posterSrc; await image.decode();
        const still = pixels(image);
        let total = 0;
        for (let index = 0; index < frame.length; index += 4) total += Math.abs(frame[index] - still[index]) + Math.abs(frame[index + 1] - still[index + 1]) + Math.abs(frame[index + 2] - still[index + 2]);
        return total / (frame.length / 4) / 3;
      }, clip);
      assert.ok(difference < 8, `${clip.poster} is frame 0 of ${clip.video} (mean difference ${difference.toFixed(2)})`);
    }
    await posters.close();
    checks.push(`${title}: every poster matches frame 0 of its video.`);

    // Training lists every technique but the white-belt starters.
    if (inTraining(move)) {
      const training = await open({ viewport: { width: 1440, height: 900 } });
      await checkTraining(page, { base, search: preview, moveId, views: views.fighter, unity: watchUnity(page), capture, checks });
      await training.close();
    } else checks.push(`${title}: Training does not list this white-belt starter, so its clip is checked in the Academy only.`);

    // A technique that starts only from the top of the guard has no start of
    // its own in the Academy. Its clips play by the same rule as every other's.
    if (!arenaStart(move)) {
      checks.push(`${title}: the Academy offers no start in a position it starts from, so its Academy win was not checked here.`);
      continue;
    }
    // The player, who has learned it, wins with it in the Academy.
    const fight = await seededFight(move);
    const unity = watchUnity(page);
    await playArena(page, {
      base, search: preview, moveId, unity,
      want: (seen) => seen.fighter >= 1,
      onWin: async (win) => { if (win.performer === 'fighter') await checkArenaWin(page, { win, moveId, views, unity, title }); },
    });
    await fight.close();
    checks.push(`${title}: the player's Academy win plays the real clip, labelled as theirs, with no Unity request.`);
  }

  // A separately approved draft is exercised without treating it as accepted
  // bilateral choreography. Its canonical poster can be a later native frame.
  for (const moveId of ownerDrafts) {
    const search = '?studies=off'; // Exercise the earlier one-sided draft separately from the new pair.
    assert.equal(techniqueClipReady(moveId, unrealClipViews), false);
    const views = { fighter: unrealClipViews(moveId, 'fighter'), opponent: unrealClipViews(moveId, 'opponent') };
    assert.equal(views.fighter.length, 1);
    assert.ok(isOwnerPublishedDraft(views.fighter[0]));
    assert.deepEqual(views.opponent, [], 'no old opposite-performer take is paired with this draft');
    const move = curriculumMove(moveId);
    const training = await open({ viewport: { width: 1440, height: 900 } });
    await checkTraining(page, { base, search, moveId, views: views.fighter, unity: watchUnity(page), capture, checks });
    assert.equal(await techniqueStage(page, CARD).getByRole('button', { name: 'Front', exact: true }).count(), 0);
    await training.close();
    const fight = await seededFight(move);
    const unity = watchUnity(page);
    const seen = await playArena(page, { base, search, moveId, unity,
      want: counts => counts.fighter >= 1 && counts.opponent >= 1,
      playerTries: counts => counts.fighter < 1,
      onWin: async win => {
        if (win.performer === 'fighter') {
          await checkArenaWin(page, { win, moveId, views, unity, title: move.name });
          assert.equal(await techniqueStage(page, MAT).getByRole('button', { name: 'Front', exact: true }).count(), 0);
          await capture(`owner-draft-${moveId}-player-arena`);
        } else {
          await page.locator(`${MAT} .unity-stage[data-engine="unity"]`).waitFor({ timeout: 15000 });
          assert.equal(await techniqueStage(page, MAT).count(), 0, 'the rival never borrows the fighter draft');
        }
      },
    });
    await fight.close();
    if (arenaStart(move)?.position === 'standing') {
      const phone = await seededFight(move, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const mobileUnity = watchUnity(page);
      try {
        await playArena(page, { base, search, moveId, unity: mobileUnity, want: counts => counts.fighter >= 1,
          onWin: async win => {
            if (win.performer !== 'fighter') return;
            assert.ok(win.stanceBox, 'the standing match has a picture immediately before the exchange');
            await checkArenaWin(page, { win, moveId, views, unity: mobileUnity, title: move.name });
          },
        });
      } finally { await phone.close(); }
    }
    checks.push(`${move.name}: exact owner-approved draft plays in Training/player Academy with its flaw note and no Front view; rival win selects the prior Unity stage (${seen.headlines.join('; ')}). Unity is withheld in this routing suite, so this does not certify rival WebGL playback.`);
  }

  // Preserve the earlier Unity and standing reference routes in preview mode.
  const shown = { unity: [], picture: [], arenaOnly: [] };
  const unityStage = (scope) => page.locator(`${scope} .unity-stage[data-engine="unity"]`);
  const positionPicture = (scope) => page.locator(`${scope} .unity-unavailable .grappling-snapshot-stage`);
  if (waiting.length) {
    const training = await open({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/${preview}`);
    await page.getByRole('button', { name: 'Training', exact: true }).click();
    for (const moveId of waiting) {
      const move = curriculumMove(moveId);
      // Training does not list the white-belt starters. They follow below.
      if (!inTraining(move)) { shown.arenaOnly.push(moveId); continue; }
      const unity = resolveUnityMove(move.id) !== null;
      await openTrainingTechnique(page, move);
      const reference = move.starts[0] === 'standing' ? page.locator(`${CARD} ${stanceStage} canvas[data-ready="true"]`).first() : positionPicture(CARD);
      await (unity ? unityStage(CARD) : reference).waitFor({ timeout: 15000 });
      assert.equal(await page.locator(`${CARD} [aria-label="Standing view"], ${CARD} .unreal-position-still`).count(), 0, moveId);
      assert.equal(await techniqueStage(page, CARD).count(), 0, `${moveId} has no Unreal clips of every performer it needs, so it shows none`);
      if (!unity) assert.equal(await page.locator(`${CARD} .unity-stage`).count(), 0, `Unity has no animation of ${moveId}, so it shows the position picture`);
      assert.equal(await page.locator(`${CARD} .training-animation-head h3`).textContent(), unity ? 'Movement preview' : 'Position reference', moveId);
      shown[unity ? 'unity' : 'picture'].push(moveId);
    }
    assert.equal(new URL(page.url()).search, preview, 'the preview retains the configured engine');
    await training.close();
    checks.push(`In preview mode, Training shows the Unity stage for ${shown.unity.join(', ') || 'no technique'} and the position picture for the other ${shown.picture.length} techniques that do not have clips of every performer they need.`);
  }
  // Training does not list the white-belt starters; the Academy offers them to
  // every player. The player chooses one until both the player and the rival
  // have won an exchange with it, and each of those wins shows the Unity stage
  // only if Unity animates the technique (it animates no starter). A hold
  // keeps the stance, and other moves use the position picture.
  for (const moveId of shown.arenaOnly) {
    const move = curriculumMove(moveId);
    const unity = resolveUnityMove(move.id) !== null;
    const hold = move.id === 'protect-position';
    const fight = await seededFight(move);
    const seen = await playArena(page, {
      base, search: preview, moveId,
      want: (counts) => counts.fighter >= 1 && counts.opponent >= 1,
      onWin: async (win) => {
        if (hold) await settledArenaPosition(move, win.performer);
        else await (unity ? unityStage(MAT) : positionPicture(MAT)).waitFor({ timeout: 15000 });
        assert.equal(await techniqueStage(page, MAT).count(), 0, `${moveId} has no Unreal clips of every performer it needs, so the Academy shows none (${win.headline})`);
        if (!unity) assert.equal(await page.locator(`${MAT} .unity-stage`).count(), 0, `Unity has no animation of ${moveId} (${win.headline})`);
      },
    });
    assert.equal(new URL(page.url()).search, preview, 'the preview retains the configured engine');
    await fight.close();
    console.log('Academy fallback passed for both winners:', moveId);
    checks.push(`Training does not list ${move.name}. In the Academy, the wins with it by the player and by the rival (${seen.headlines.join('; ')}) show the ${unity ? 'Unity stage' : hold ? 'standing animation' : 'position picture'} and no technique clip.`);
  }
  report.techniqueClips.shown = shown;
  quietUnity = false;

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every clip asset must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, layouts, playback: playback.length, images: images.length, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true, timeout: 10000 }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, layouts, playback, images, pageErrors: errors, consoleErrors, runnerErrors: runner.errors, expectedConsoleErrors, failedResponses });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
}
