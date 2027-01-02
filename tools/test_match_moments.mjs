// Check the personalized standing greeting on the release build and the regular match-result movies in a fixture build.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import { chooseOpponent } from './arena_opponent.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { defaultNpcs } from '../src/storage.js';
import { MATCH_GREETING, MATCH_LOSS, MATCH_MOMENT_IDS, MATCH_MOMENT_TITLES, MATCH_WIN, isMatchMoment } from '../src/unreal/matchMoments.js';
import { DEFAULT_STANCE, stanceLoop } from '../src/unreal/stances.js';
import { UNREAL_CLIPS, findUnrealClip } from '../src/unreal/techniqueClips.js';
import { MATCH_MOMENT_CLIP } from './import_unreal_clips.mjs';
import { checkLegend, legendLines } from './unreal_technique_checks.mjs';
import { runnerNetwork } from './runner_network.mjs';
import { seedRivalStance, waitForMovingStance } from './standing_animation_browser.mjs';
import { findStandingMotion } from '../src/unreal/standingMotion.js';

const dist = resolve(process.env.JIUQUEST_BROWSER_DIST || 'dist');
const work = resolve('tmp/match-moments');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'match-moments');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], expectedConsoleErrors = [], failedResponses = [], layouts = [];
const runner = runnerNetwork('match-moments');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.glb': 'model/gltf-binary' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'The personalized standing greeting and fixture result movies in desktop Chromium, with phone viewport and touch emulation.' };
const MAT = '.mat-window';
// A wide screen with a mouse, and a phone with touch.
const SIZES = [
  { name: 'desktop', touch: false, options: { viewport: { width: 1440, height: 900 } } },
  { name: 'phone', touch: true, options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];
// The narrowest phone, for one pass over the greeting and the header.
const NARROW = { name: 'phone-320', touch: true, options: { viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true } };
// A returning player who has learned the Guillotine choke and has the matches
// behind them. From a standing start the choke beats anything the first rival
// can answer with and ends the match by submission in the first exchange,
// whatever order its steps are in: the player always wins.
const WINNER = { selectedFighterId: 'clipper', fighters: [{ id: 'clipper', name: 'Clipper', matches: 1000,
  watchedTechniques: ['guillotine-choke'], progress: { 'guillotine-choke': 50 } }] };
const WINNING_TECHNIQUE = 'Guillotine choke';
// Only a choke and its counter are enabled in these finish fixtures. A rookie
// defending against the third rival faces the choke as the sole legal attack.
const ROOKIE = { selectedFighterId: 'rookie', fighters: [{ id: 'rookie', name: 'Rookie',
  watchedTechniques: ['guillotine-defense'], progress: { 'guillotine-defense': 5 } }] };
const STRONG_RIVAL = defaultNpcs[2];
const LOSING_TECHNIQUE = 'Guillotine Defense';
// Math.random is replaced by this seeded generator, so a run repeats and the
// test bundle and the release build play the same match.
const SEED = 20261115;
// The greeting opens and closes on a pair in the neutral wrestling loop.
const IDLE = stanceLoop(DEFAULT_STANCE, DEFAULT_STANCE);
const IDLE_CLIP = arenaPlaybackClip(findUnrealClip(IDLE.moveId, IDLE.performerSide));
const FIXTURE_SECONDS = IDLE_CLIP.frames / IDLE_CLIP.fps;
let browser, server, page, size, bundle, base, bundles = {}, fixtures = [], momentRequests = [];
// The fixture: the standing stance's files of the player's athlete, relabelled
// as a match moment that plays once.
function fixtureClips(moveId) {
  return ['side', 'front'].map((camera) => {
    const source = findUnrealClip('standing_stance', 'fighter', camera);
    assert.ok(source, `standing_stance/fighter-${camera} is published`);
    assert.ok(source.frames >= MATCH_MOMENT_CLIP.minFrames && source.frames <= MATCH_MOMENT_CLIP.maxFrames, 'the fixture is as long as a moment may be');
    const name = `${moveId}/fighter-${camera}`;
    return { ...source, moveId, video: `/assets/unreal-clips/${name}.mp4`, poster: `/assets/unreal-clips/${name}.webp`, loops: false, posterFrame: 0 };
  });
}

async function buildBundle(variant, clips) {
  const outDir = resolve(work, `dist-${variant}`);
  const data = `// Test bundle only: the real clip list, less any real match moment entries, plus fixture entries for ${MATCH_MOMENT_IDS.join(', ')}.\nexport default Object.freeze([\n${[...UNREAL_CLIPS.filter((clip) => !MATCH_MOMENT_IDS.includes(clip.moveId)), ...clips].map((clip) => `  Object.freeze(${JSON.stringify(clip)}),`).join('\n')}\n]);\n`;
  const target = resolve('src/unreal/techniqueClips.data.js').replace(/\\/g, '/').toLowerCase();
  let swapped = false;
  process.env.VITE_COMBAT_ENGINE = 'unity';
  await build({
    root: resolve('.'),
    logLevel: 'warn',
    plugins: [{ name: 'fixture-match-moments', enforce: 'pre', load(id) {
      if (resolve(id.split('?')[0]).replace(/\\/g, '/').toLowerCase() !== target) return null;
      swapped = true;
      return data;
    } }],
    build: { outDir, emptyOutDir: true, copyPublicDir: false },
  });
  assert.equal(swapped, true, 'the clip list was replaced in the test bundle');
  const scripts = await readdir(resolve(outDir, 'assets'));
  const text = (await Promise.all(scripts.filter((file) => file.endsWith('.js')).map((file) => readFile(resolve(outDir, 'assets', file), 'utf8')))).join('\n');
  for (const clip of clips) assert.ok(text.includes(clip.video), `${clip.video} is in the ${variant} bundle`);
  return outDir;
}

// The bundle's own files first, then the release build. In the test bundle a
// fixture path is served from the stance file it relabels; the release build
// gets its own files, the real greeting among them.
async function staticSite() {
  await stat(resolve(dist, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const asked = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const pathname = bundle === dist ? asked : asked.replace(new RegExp(`^/assets/unreal-clips/(${MATCH_MOMENT_IDS.join('|')})/`), '/assets/unreal-clips/standing_stance/');
      const relative = `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`;
      for (const root of [...new Set([bundle, dist])]) {
        const file = resolve(root, relative);
        if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
        const body = await readFile(file).catch(() => null);
        if (!body) continue;
        const headers = { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
        // Byte ranges, as the real host serves them.
        const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
        if (range && (range[1] || range[2])) {
          const start = range[1] ? Number(range[1]) : Math.max(0, body.length - Number(range[2]));
          const end = range[1] && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
          if (start > end || start >= body.length) { response.writeHead(416, { 'Content-Range': `bytes */${body.length}` }); response.end(); return; }
          response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${body.length}`, 'Content-Length': end - start + 1 });
          response.end(body.subarray(start,end+1));
          return;
        }
        response.writeHead(200, { ...headers, 'Content-Length': body.length });
        response.end(body);
        return;
      }
      response.writeHead(404); response.end('Not found');
    } catch { response.writeHead(500); response.end(); }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  runner.serving(server);
  return `http://127.0.0.1:${server.address().port}`;
}

// Observe real stage transitions and result-video transport independently of the test's polling.
function watchPage() {
  const log = window.__moments = { stages:[], transport:[], finishedWithoutToggle:0 };
  const at = () => Math.round(performance.now());
  let last = null;
  const look = () => {
    const mat = document.querySelector('.mat-window');
    if (!mat) return;
    const stage = mat.querySelector('.unreal-clip-stage');
    const now = stage ? `${stage.dataset.kind}:${stage.dataset.move}` : 'other';
    if (now !== last) { last = now; log.stages.push({ at: at(), stage: now }); }
    if (window.__expectToggle && document.querySelector('.arena-outcome[data-finished="true"]') && !mat.querySelector('.mat-view-toggle')) log.finishedWithoutToggle += 1;
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-kind', 'data-move', 'data-finished'] });
  // `playing` can fire again after buffering without a new playback. Keep
  // actual play sessions and progress separately, including element identity,
  // so a once-only check can still detect a replay, rewind or replaced video.
  const videoIds = new WeakMap();
  let nextVideoId = 0;
  for (const type of ['play', 'ended', 'seeking', 'timeupdate', 'error']) {
    document.addEventListener(type, (event) => {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement)) return;
      if (!videoIds.has(video)) videoIds.set(video, ++nextVideoId);
      log.transport.push({ at: at(), type, element: videoIds.get(video), path: new URL(video.currentSrc || video.src, location.href).pathname, time: video.currentTime });
    }, true);
  }
}

// `saved` is a player to start from; `blocked` lists clip files this context
// cannot load (their errors are expected); `release` serves the release build
// alone, with no fixture.
async function open({ saved = null, blocked = [], reducedMotion = 'no-preference', release = false } = {}) {
  bundle = release ? dist : bundles.moments;
  const context = await browser.newContext({ deviceScaleFactor: 1, reducedMotion, ...size.options });
  await enableFullCurriculum(context, saved ? { arena: ['guillotine-choke', 'guillotine-defense'] } : {});
  await seedRivalStance(context, DEFAULT_STANCE, saved);
  await context.addInitScript((seed) => {
    let state = seed >>> 0;
    Math.random = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = Math.imul(state ^ (state >>> 15), state | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }, SEED);
  await context.addInitScript(watchPage);
  page = await context.newPage();
  // A Unity stage shows, but Unity itself is not started.
  await page.route('**/unity/build-manifest.json', (route) => route.fulfill({ status: 404, body: 'Unity is not started by this suite' }));
  for (const file of blocked) await page.route((url) => url.pathname === '/assets/unreal-clips/' + file, (route) => route.abort());
  const asked = momentRequests = [];
  page.on('request', (request) => { const { pathname } = new URL(request.url()); if (/^\/assets\/(unreal-clips|arena\/dojo)\/match_/.test(pathname)) asked.push(pathname); });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const entry = { text: message.text(), location: message.location() };
    if (runner.take(entry)) return;
    // Unity's missing manifest and the blocked clips are expected; anything else is not.
    const where = `${entry.text} ${entry.location?.url ?? ''}`;
    const expected = /unity|build-manifest/i.test(where) || (blocked.length > 0 && /unreal-clips|ERR_FAILED|media/i.test(where));
    (expected ? expectedConsoleErrors : consoleErrors).push(entry);
  });
  page.on('response', (response) => {
    if (response.status() < 400 || new URL(response.url()).pathname === '/unity/build-manifest.json') return;
    failedResponses.push({ url: response.url(), status: response.status() });
  });
  return context;
}

// `atRest` waits first: a position picture just asked for is still fading in,
// and a tapped button still shows the browser's own tap highlight. The picture
// then shows the screen as it stays.
async function capture(name, { atRest = false } = {}) {
  if (atRest) await page.waitForTimeout(1200);
  const file = resolve(artifacts, `${size.name}-${name}.png`);
  const data = await page.screenshot({ path: file });
  images.push({ name: `${size.name}-${name}`, path: file, bytes: data.length });
}

// A real press with the pointer this screen has: a mouse click or a touch tap.
const press = (locator) => (size.touch ? locator.tap() : locator.click());
const button = (name) => page.getByRole('button', { name, exact: true });
const navButton = (name) => page.getByRole('navigation', { name: 'Main', exact: true }).getByRole('button', { name, exact: true });
const restartButton = () => page.locator('.arena-page-heading').getByRole('button', { name: 'Restart match' });
const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const log = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__moments)));
// A buffer resume is not another play session. An intentional test pause can
// add one session, but no once-only check permits a seek, rewind or remount.
function checkPlaySession(seen, path, { plays = 1, ends = 1 } = {}) {
  const events = seen.transport.filter((entry) => entry.path === path);
  assert.equal(events.filter((entry) => entry.type === 'play').length, plays, `${path}: expected play sessions`);
  assert.equal(events.filter((entry) => entry.type === 'ended').length, ends, `${path}: expected completed passes`);
  assert.equal(new Set(events.map((entry) => entry.element)).size, 1, `${path}: kept the same video element`);
  assert.equal(events.filter((entry) => ['seeking', 'error'].includes(entry.type)).length, 0, `${path}: did not seek, rewind or fail`);
  for (let index = 1; index < events.length; index += 1) {
    assert.ok(events[index].time >= events[index - 1].time, `${path}: did not reset progress`);
  }
  return events;
}
const stages = async () => (await log()).stages.map((entry) => entry.stage);
const stanceStage = () => page.locator(`${MAT} .unreal-clip-stage[data-kind="stance"]`);
const momentStage = (id) => page.locator(`${MAT} .unreal-clip-stage[data-kind="moment"]${id ? `[data-move="${id}"]` : ''}`);
const MOMENT_VIDEO = `${MAT} .unreal-clip-stage[data-kind="moment"] video`;
const toggle = () => page.locator(`${MAT} .mat-view-toggle`);
const techniquePanel = () => page.locator('aside[aria-label="Technique selection"]');
const firstTechnique = () => techniquePanel().locator('.combat-moves button:not([disabled])').first();
const technique = (name) => techniquePanel().locator('.combat-moves .combat-group').first().locator('button').filter({ has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) });
const hint = (text) => techniquePanel().locator('.section-heading p').filter({ hasText: text }).waitFor();
const texts = async (locator) => (await locator.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());
// Two painted frames: everything the last press set off has been drawn.
const painted = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
// A box in page coordinates, so scrolling does not move it.
const pageBox = (locator) => locator.evaluate((element) => { const rect = element.getBoundingClientRect(); return { x: Math.round(rect.x + window.scrollX), y: Math.round(rect.y + window.scrollY), width: Math.round(rect.width), height: Math.round(rect.height) }; });
const sameBox = (left, right) => ['x', 'y', 'width', 'height'].every((key) => Math.abs(left[key] - right[key]) <= 1);
const onHeading = () => page.evaluate(() => document.activeElement?.matches('aside[aria-label="Technique selection"] .section-heading') === true);

// What the one <video> in the mat window is doing.
const video = () => page.locator(`${MAT} .unreal-clip-stage video`).evaluate((element) => ({
  path: new URL(element.currentSrc || element.src).pathname, poster: new URL(element.poster, location.href).pathname,
  paused: element.paused, ended: element.ended, time: element.currentTime, duration: element.duration, ready: element.readyState,
  loop: element.loop, muted: element.muted, inline: element.playsInline, controls: element.controls, mark: element.dataset.mark ?? null,
}));
// Waits until the page sees a clip playing, and gives the moment of the clip
// (in seconds) at which the page saw it.
const untilPlaying = async (kind, path) => (await page.waitForFunction(({ selector, wanted }) => {
  const element = document.querySelector(selector);
  return Boolean(element) && new URL(element.currentSrc || element.src).pathname === wanted && element.readyState >= 2 && !element.paused && element.currentTime > 0.05 && element.currentTime;
}, { selector: `${MAT} .unreal-clip-stage[data-kind="${kind}"] video`, wanted: path }, { timeout: 30000 })).jsonValue();
const untilEnded = () => page.waitForFunction((selector) => document.querySelector(selector)?.ended === true, MOMENT_VIDEO, { timeout: 30000 + FIXTURE_SECONDS * 1000 });

async function openArena(search = '') {
  // These fixtures target the registered backdrop and atlas-frame handoff.
  const query = new URLSearchParams(search);
  query.set('stancePlayer', 'legacy');
  await page.goto(`${base}/?${query}`);
  await press(navButton('Academy'));
  await stanceStage().waitFor();
  await waitForMovingStance(page,IDLE_CLIP);
}

// The words and the picture of a moment's stage.
async function checkMomentStage(id, { held }) {
  const stage = momentStage(id);
  const clip = fixtures.find((item) => item.moveId === id && item.camera === 'side');
  const title = MATCH_MOMENT_TITLES[id];
  const [fighterName, opponentName] = await page.locator('.arena-top .fighter-card strong').allTextContents();
  assert.deepEqual([await stage.getAttribute('aria-label'), await stage.getAttribute('data-camera'), await stage.getAttribute('data-held')], [`${title}, Unreal Engine clip`, 'side', held ? 'true' : 'false']);
  assert.deepEqual(await stage.locator('.unreal-clip-heading > *').allTextContents(), ['Unreal Engine', title]);
  assert.equal(await stage.locator('video').getAttribute('aria-label'), `${title}. ${fighterName} in the white gi and ${opponentName} in the navy gi, seen from the side.`);
  const legend = await stage.locator('.unreal-clip-legend').innerText();
  assert.ok(legend.includes(`${fighterName} (you): white gi`) && legend.includes(`${opponentName}: navy gi`) && legend.includes('Athletes and colors are fixed in this clip.'), legend);
  checkLegend(await legendLines(page, MAT), `${size.name} ${id}`);
  const state = await video();
  assert.deepEqual([state.path, state.poster, state.loop, state.muted, state.inline, state.controls], [clip.video, clip.poster, false, true, true, false], `${id} is silent, inline and never loops`);
  // Behind the greeting's video is the still of the stance loop it took the
  // place of, trimmed as the video is. The end of a match has none.
  const still = await stage.locator('.unreal-clip-viewport').evaluate((element) => {
    const style = getComputedStyle(element);
    const url = /^url\("(.+)"\)$/.exec(style.backgroundImage)?.[1];
    return { path: url ? new URL(url).pathname : null, size: style.backgroundSize, position: style.backgroundPosition, video: getComputedStyle(element.querySelector('video')).objectPosition };
  });
  assert.deepEqual([still.path, still.size, still.position, still.video], [held ? null : IDLE_CLIP.poster, 'cover', '50% 70%', '50% 70%'], `${id}: the still behind the picture`);
  assert.equal(await page.locator(`${MAT} .unreal-clip-stage`).count(), 1, 'one stage in the mat window');
  assert.equal(await page.locator(`${MAT} .unity-stage, ${MAT} .unity-unavailable, ${MAT} .grappling-snapshot-stage`).count(), 0, 'the moment is the only picture');
  return state;
}

// The personalized greeting uses the same room, saved fighters and canvas as
// the standing loop. The fixed match-result movie remains covered below.
async function personalizedGreeting() {
  const context = await open({ release:true });
  try {
    await openArena();
    const loop = stanceStage();
    const greeting = momentStage(MATCH_GREETING);
    const box = await pageBox(loop.locator('.unreal-clip-viewport'));
    await press(button('START'));
    await greeting.locator('canvas[data-ready="true"]').waitFor();
    assert.equal(await greeting.locator('video').count(),0);
    assert.deepEqual(await texts(greeting.getByRole('button')),['Skip']);
    assert.equal(await onHeading(),true,'START keeps keyboard focus on the technique heading');
    assert.ok(sameBox(box,await pageBox(greeting.locator('.unreal-clip-viewport'))),'the opening shares the loop viewport');
    await greeting.waitFor({ state:'detached',timeout:30000 });
    await waitForMovingStance(page,IDLE_CLIP);
    assert.equal((await stages()).filter(stage=>stage==='moment:'+MATCH_GREETING).length,1,'the opening plays once');
    assert.deepEqual(momentRequests,[],'the personalized opening does not fetch a fixed-cast movie or poster');
    await loop.getByRole('button',{name:'Pause',exact:true}).focus();
    await restartButton().evaluate(button=>button.click());
    await greeting.locator('canvas[data-ready="true"]').waitFor();
    assert.ok(await onHeading(),'restarting from a disappearing control restores focus to the heading');
    await press(greeting.getByRole('button',{name:'Skip',exact:true}));
    await waitForMovingStance(page,IDLE_CLIP);
    if (!size.touch) {
      await page.keyboard.press('Tab');
      assert.equal(await firstTechnique().evaluate(element=>element===document.activeElement),true);
    }
    await press(loop.getByRole('button',{name:'Pause',exact:true}));
    await press(restartButton());
    await greeting.locator('canvas[data-ready="true"]').waitFor();
    await greeting.waitFor({state:'detached',timeout:30000});
    await loop.getByRole('button',{name:'Play',exact:true}).waitFor();
    const pose = loop.locator('canvas[data-ready="true"]');
    const held = await pose.getAttribute('data-frame');
    await page.waitForTimeout(200);
    assert.equal(await pose.getAttribute('data-frame'),held,'the handoff preserves a paused loop');
    await press(loop.getByRole('button',{name:'Play',exact:true}));
    await waitForMovingStance(page,IDLE_CLIP);
    await press(restartButton());
    await greeting.waitFor();
    await page.getByRole('radio',{name:'Sambo Crouch',exact:true}).check();
    await waitForMovingStance(page,findUnrealClip('stance_sambo','fighter','side'));
    assert.equal(await greeting.count(),0,'choosing a different stance interrupts the opener');
    await page.getByRole('radio',{name:'Wrestling Stance',exact:true}).check();
    await waitForMovingStance(page,IDLE_CLIP);
    await press(restartButton());
    await greeting.waitFor();
    await press(firstTechnique());
    await page.locator('.sequence-panel .order-stack').waitFor();
    await greeting.waitFor({state:'detached'});
  } finally { await context.close(); }
  checks.push(size.name+' shows the personal greeting once. Skip, restart, pause, keyboard focus, choosing a stance and choosing a technique all hand off to the selected view.');
}

async function greetingScopes() {
  const context = await open({release:true,reducedMotion:'reduce'});
  try {
    await page.goto(base+'/?stancePlayer=legacy'); await press(navButton('Academy'));
    const canvas = stanceStage().locator('canvas[data-ready="true"]');
    await canvas.waitFor();
    await press(button('START'));
    await hint('Select your response from standing.');
    assert.equal(await canvas.getAttribute('data-frame'),'0');
    assert.deepEqual((await stages()).filter(key=>key.startsWith('moment:')),[]);
    assert.deepEqual(momentRequests,[]);
  } finally { await context.close(); }

  const switched = await open({release:true});
  try {
    await openArena();
    const loop = stanceStage();
    await press(loop.getByRole('button',{name:'Pause',exact:true}));
    await press(loop.getByRole('button',{name:'Play',exact:true}));
    await press(button('START'));
    const greeting = momentStage(MATCH_GREETING);
    await greeting.locator('canvas[data-ready="true"]').waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    await greeting.waitFor({state:'detached'});
    const pose = loop.locator('canvas[data-ready="true"]');
    await pose.waitFor();
    await loop.getByRole('button',{name:'Play',exact:true}).waitFor();
    const held = await pose.getAttribute('data-frame');
    await page.waitForTimeout(250);
    assert.equal(await pose.getAttribute('data-frame'),held,'enabling reduced motion during the greeting pauses the returning loop');
    await press(loop.getByRole('button',{name:'Play',exact:true}));
    await waitForMovingStance(page,IDLE_CLIP);
    checks.push(size.name+' pauses the returning stance when reduced motion is enabled during a greeting. Explicit Play resumes the loop.');
  } finally { await switched.close(); }

  for (const [stance, camera] of [['Wrestling Stance','front'],['Karate Stance','side'],['Boxer Shell','front'],['Muay Thai Guard','front']]) {
    const scope = await open({release:true});
    try {
      await openArena();
      await page.getByRole('radio',{name:stance,exact:true}).check();
      if (camera==='front') await press(stanceStage().getByRole('button',{name:'Front',exact:true}));
      const choice = stanceLoop(stance.toLowerCase(), DEFAULT_STANCE);
      const clip = findUnrealClip(choice.moveId,choice.performerSide,camera);
      await waitForMovingStance(page,clip);
      await press(button('START'));
      await hint('Select your response from standing.');
      await waitForMovingStance(page,clip);
      assert.equal(await stanceStage().getAttribute('data-camera'),camera);
      assert.deepEqual((await stages()).filter(key=>key.startsWith('moment:')),[]);
      assert.deepEqual(momentRequests,[]);
    } finally { await scope.close(); }
  }
  checks.push(size.name+' skips the greeting for reduced motion, Front and named stances while preserving the saved stance and camera.');
}

async function unavailableGreeting() {
  for (const interrupted of ['abort','timeout','late']) {
    const context = await open({release:true,blocked:['personalized-greeting']});
    let release, signal;
    const waiting = new Promise(resolve => { release = resolve; });
    const intercepted = new Promise(resolve => { signal = resolve; });
    try {
      await page.route(url => /\/stance-motion\/.*greeting/i.test(url.pathname), async route => {
        signal();
        if (interrupted === 'abort') await route.abort();
        else { await waiting; await route.continue().catch(() => {}); }
      });
      await openArena();
      await press(button('START'));
      await Promise.race([intercepted, page.waitForTimeout(4000).then(() => { throw Error('The greeting atlas was never requested'); })]);
      const greeting = momentStage(MATCH_GREETING);
      if (interrupted === 'late') {
        await page.waitForTimeout(200);
        assert.equal(await greeting.locator('video').count(),0);
        release();
        await greeting.locator('canvas[data-ready="true"]').waitFor();
        await press(greeting.getByRole('button',{name:'Skip',exact:true}));
      } else {
        await greeting.waitFor({state:'detached',timeout:12000});
        release();
      }
      await waitForMovingStance(page,IDLE_CLIP);
      assert.deepEqual(momentRequests,[],'a delayed opening never substitutes fixed-cast footage');
      await press(firstTechnique());
      await page.locator('.sequence-panel .order-stack').waitFor();
    } finally { release(); await context.close(); }
  }
  checks.push(size.name+' handles a delayed, failed or timed-out greeting and continues the same match.');
}

async function delayedMiddlePose() {
  const shot = findStandingMotion(MATCH_GREETING,'fighter','side');
  const middle=shot.keys.find(k=>k.startFrame>=28 && k.startFrame<65 && k.wardrobe?.base);
  assert.ok(middle,'the greeting has a personalized middle gesture pose');
  const context=await open({release:true});
  let release,requested;
  const waiting=new Promise(resolve=>{release=resolve;});
  const intercepted=new Promise(resolve=>{requested=resolve;});
  try {
    await openArena();
    const order=new Map(shot.keys.flatMap((key,index)=>key.wardrobe ? [[key.wardrobe.base,index]] : []));
    const requestedKeys=[];
    page.on('request',request=>{
      const key=order.get(new URL(request.url()).pathname);
      if (key!==undefined) requestedKeys.push(key);
    });
    await page.route(url=>url.pathname===middle.wardrobe.base,async route=>{
      requested(); await waiting; await route.continue().catch(()=>{});
    });
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(()=>Date.now()+250));
    await press(button('START'));
    const canvas=momentStage(MATCH_GREETING).locator('canvas[data-ready="true"]');
    await canvas.waitFor();
    await new Promise(resolve=>setTimeout(resolve,220));
    assert.ok(requestedKeys.every(index=>index<=2),'only the next two pose surfaces may start during the first frame');
    const advance=async target=>{
      for(let i=0;i<target*3+40;i++){
        if(Number(await canvas.getAttribute('data-frame'))>=target)return;
        await page.clock.runFor(20);
        // Permit the rest of the real browser image requests to decode.
        await new Promise(resolve=>setTimeout(resolve,12));
      }
      assert.fail('The opening did not reach gesture frame '+target);
    };
    await advance(middle.startFrame-1);
    await Promise.race([intercepted,new Promise((_,reject)=>setTimeout(()=>reject(Error('The delayed gesture surface was never requested')),4000))]);
    const held=await canvas.getAttribute('data-frame');
    await page.clock.runFor(350);
    assert.equal(await canvas.getAttribute('data-frame'),held,'the greeting holds its last painted pose at the missing surface');
    release();
    await advance(middle.startFrame+2);
    await page.clock.resume();
    await press(momentStage(MATCH_GREETING).getByRole('button',{name:'Skip',exact:true}));
    await waitForMovingStance(page,IDLE_CLIP);
    assert.deepEqual(momentRequests,[]);
  } finally { release(); await context.close(); }
  checks.push(size.name+' plays its warm opening before a later gesture downloads, holds at that transition and resumes when the surface decodes.');
}

// ---- The end of a match ----

// Starts a match on the feet and plays it to its end. Returns who won.
async function playToTheEnd({ techniqueName, rival = null, expectToggle }) {
  if (rival) await chooseOpponent(page, rival.id);
  await page.evaluate((expect) => { window.__expectToggle = expect; }, expectToggle);
  await press(button('START'));
  const outcome = page.locator('.arena-outcome');
  await press(technique(techniqueName));
  await page.locator('.sequence-panel .order-stack').waitFor();
  await press(button('Submit sequence'));
  await outcome.waitFor();
  const headline = (await outcome.locator('span').first().innerText()).replace(/\s+/g, ' ').trim();
  assert.equal(await outcome.getAttribute('data-finished'), 'true', headline);
  assert.match(headline, /wins by submission with Guillotine choke/i);
  return { rounds: 1, playerWins: (await outcome.getAttribute('class')).includes('success'), headline };
}

// What the mat window shows under its header, with nothing that differs from
// one page load to the next.
const matPicture = () => page.locator(MAT).evaluate((mat) => {
  let html = [...mat.children].filter(child => !child.matches('.mat-window-header')).map(child => child.outerHTML).join('\n');
  for (const filter of mat.querySelectorAll('filter[id]')) {
    html = html.replaceAll(`url(&quot;#${filter.id}&quot;)`, 'url(#…)');
  }
  return html.replace(/\s(id|for|aria-labelledby|aria-describedby)="[^"]*"/g, ' $1="…"');
});
const pictureReady = () => page.waitForFunction((selector) => {
  const stage = document.querySelector(`${selector} .grappling-snapshot-stage`);
  return Boolean(stage) && ['ready', 'error'].includes(stage.dataset.ready);
}, MAT, { timeout: 15000 });
// The picture's box, and how far under the top of the mat window it starts.
const pictureBox = async () => {
  const [box, mat] = [await pageBox(page.locator(`${MAT} > :not(.mat-window-header)`).first()), await pageBox(page.locator(MAT))];
  return { ...box, fromTop: box.y - mat.y };
};

// A finished match in the release build: what "Final exchange" has to show.
async function finishedWithoutMoments({ saved, techniqueName, rival, search }) {
  const context = await open({ saved, release: true });
  await openArena(search);
  const result = await playToTheEnd({ techniqueName, rival, expectToggle: false });
  await pictureReady();
  await painted();
  assert.equal(await page.locator(`${MAT} .mat-window-header, ${MAT} .mat-view-toggle, ${MAT} [data-kind="moment"]`).count(), 0, 'the release build shows no toggle and no moment at the end of a match: neither the win nor the loss is published');
  const picture = { html: await matPicture(), box: await pictureBox() };
  // The one moment it draws is the greeting, at the start, cut short by the first technique.
  assert.deepEqual((await stages()).filter((stage) => stage.startsWith('moment:')), [`moment:${MATCH_GREETING}`], 'the only moment the release build drew is the greeting at the start of the match');
  assert.deepEqual(momentRequests, [], 'the release uses no fixed greeting or unpublished result movie');
  await context.close();
  return { result, picture };
}

async function finishedMatch({ id, saved, techniqueName, rival, search = '?studies=off', expectWin }) {
  const title = MATCH_MOMENT_TITLES[id];
  const without = await finishedWithoutMoments({ saved, techniqueName, rival, search });
  assert.equal(without.result.playerWins, expectWin, `the release build: ${without.result.headline}`);

  const context = await open({ saved });
  await openArena(search);
  const result = await playToTheEnd({ techniqueName, rival, expectToggle: true });
  // The same player, rival, technique and random numbers: the same match as in the release build.
  assert.deepEqual(result, without.result, 'the test bundle and the release build played the same match');
  // The toggle is there in the very frame the result is.
  const group = page.getByRole('group', { name: 'Match picture', exact: true });
  await group.waitFor();
  assert.equal((await log()).finishedWithoutToggle, 0, 'the toggle appears with the result, not after it');
  assert.deepEqual(await texts(group.getByRole('button')), ['Match result', 'Final exchange']);
  const pressed = () => group.getByRole('button').evaluateAll((list) => list.map((item) => item.getAttribute('aria-pressed')));
  assert.deepEqual(await pressed(), ['true', 'false'], 'with motion allowed a finished match opens on the match result');
  assert.equal(await page.locator(`${MAT} > *`).first().evaluate((element) => `${element.tagName.toLowerCase()}.${element.className}`), 'header.mat-window-header', 'the mat window starts with its header');
  assert.equal(await page.locator(`${MAT} > .mat-window-header .mat-view-toggle`).count(), 1, 'which holds the toggle');
  const toggleBox = await pageBox(toggle());
  const choiceBoxes = async () => Promise.all((await group.getByRole('button').all()).map((item) => pageBox(item)));
  const resting = await choiceBoxes();
  for (const box of resting) assert.ok(box.height >= 44 && box.width >= 44, `each choice is easy to tap (${box.width} by ${box.height})`);

  // "Match result": the moment plays once and holds its last frame, with Replay.
  const stage = momentStage(id);
  await stage.waitFor();
  await stage.scrollIntoViewIfNeeded();
  const clip = fixtures.find((item) => item.moveId === id && item.camera === 'side');
  await untilEnded();
  await checkMomentStage(id, { held: true });
  await page.waitForTimeout(600);
  const state = await video();
  assert.deepEqual([state.ended, state.paused, state.loop, await stage.getAttribute('data-ended')], [true, true, false, 'true'], `${id} rests on its last frame`);
  assert.ok(state.time >= state.duration - 1 / clip.fps, `on its last frame (${state.time} of ${state.duration})`);
  assert.deepEqual(await texts(stage.getByRole('button')), ['Replay', 'Side', 'Front']);
  for (const item of await stage.getByRole('button').all()) assert.ok((await item.boundingBox()).height >= 44, 'the stage\'s controls are easy to tap');
  assert.equal(await stage.locator('.unreal-clip-note').count(), 0, 'no note under a moment that plays by itself');
  checkPlaySession(await log(), clip.video);
  assert.equal(await fits(), true, 'nothing scrolls sideways');
  await page.locator(MAT).scrollIntoViewIfNeeded();
  await capture(`${id}-result`);
  // Replay: once more from the start, and it holds again.
  await press(stage.getByRole('button', { name: 'Replay', exact: true }));
  const replayedFrom = await untilPlaying('moment', clip.video);
  assert.ok(replayedFrom < FIXTURE_SECONDS / 2, `Replay starts from the beginning (seen playing at ${replayedFrom} of ${FIXTURE_SECONDS} seconds)`);
  await untilEnded();
  assert.equal(await stage.getByRole('button', { name: 'Replay', exact: true }).count(), 1);
  // The other view.
  await press(stage.getByRole('group', { name: 'Camera view', exact: true }).getByRole('button', { name: 'Front', exact: true }));
  await page.waitForFunction((selector) => document.querySelector(selector)?.dataset.camera === 'front', `${MAT} .unreal-clip-stage[data-kind="moment"]`);
  assert.equal((await video()).path, fixtures.find((item) => item.moveId === id && item.camera === 'front').video);

  // "Final exchange": exactly the picture the release build shows for this finished match.
  const final = group.getByRole('button', { name: 'Final exchange', exact: true });
  await press(final);
  await stage.waitFor({ state: 'detached' });
  assert.deepEqual(await pressed(), ['false', 'true']);
  await pictureReady();
  await painted();
  const picture = { html: await matPicture(), box: await pictureBox() };
  assert.equal(picture.html, without.picture.html, 'the final exchange is exactly what the release build shows');
  // The header is the only thing added: the picture has its size and sits right under the header.
  const header = await pageBox(page.locator(`${MAT} .mat-window-header`));
  assert.deepEqual([picture.box.x, picture.box.width, picture.box.height, picture.box.fromTop - without.picture.box.fromTop], [without.picture.box.x, without.picture.box.width, without.picture.box.height, header.height],
    `the picture keeps its size, under the header (${JSON.stringify({ picture: picture.box, release: without.picture.box, header })})`);
  // The toggle did not move, whichever picture is under it.
  assert.ok(sameBox(toggleBox, await pageBox(toggle())), 'the toggle stays where it is');
  assert.deepEqual(await choiceBoxes(), resting, 'and so does each choice');
  assert.equal(await fits(), true);
  await page.locator(MAT).scrollIntoViewIfNeeded();
  await capture(`${id}-final-exchange`, { atRest: true });

  // By keyboard: the focus ring shows whole, Enter and Space choose, and focus stays on the choice.
  await final.focus();
  await page.keyboard.press('Shift+Tab');
  const ring = await page.evaluate((selector) => {
    const element = document.activeElement;
    const style = getComputedStyle(element);
    const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const [box, mat] = [element.getBoundingClientRect(), document.querySelector(selector).getBoundingClientRect()];
    return { label: element.textContent, visible: element.matches(':focus-visible'), style: style.outlineStyle, width: parseFloat(style.outlineWidth), reach,
      inside: box.left - reach >= mat.left && box.right + reach <= mat.right && box.top - reach >= mat.top && box.bottom + reach <= mat.bottom };
  }, MAT);
  assert.deepEqual([ring.label, ring.visible, ring.style, ring.width >= 2, ring.inside], ['Match result', true, 'solid', true, true], `keyboard focus shows a whole ring on the toggle (${JSON.stringify(ring)})`);
  await page.keyboard.press('Enter');
  await stage.waitFor();
  assert.deepEqual([await pressed(), await page.evaluate(() => document.activeElement?.textContent)], [['true', 'false'], 'Match result'], 'Enter chooses, and focus stays on the choice');
  assert.equal(await page.locator('.combat-grid .sr-only[role="status"]').innerText(), 'Showing the match result.');
  // Shown again, the moment plays again from its start.
  await stage.scrollIntoViewIfNeeded();
  await untilPlaying('moment', clip.video);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await stage.waitFor({ state: 'detached' });
  assert.deepEqual([await pressed(), await page.evaluate(() => document.activeElement?.textContent)], [['false', 'true'], 'Final exchange'], 'Space chooses too');
  assert.equal(await page.locator('.combat-grid .sr-only[role="status"]').innerText(), 'Showing the final exchange.');
  assert.ok(sameBox(toggleBox, await pageBox(toggle())));

  // A new match takes the toggle away, and greets.
  await press(restartButton());
  await momentStage(MATCH_GREETING).locator('canvas[data-ready="true"]').waitFor();
  assert.equal(await page.getByRole('group', { name:'Match picture', exact:true }).count(),0,'a new match no longer has a result to review');
  layouts.push({ check: id, size: size.name, viewport: page.viewportSize(), rounds: result.rounds, headline: result.headline, header, toggle: toggleBox, choices: resting, picture: picture.box, releasePicture: without.picture.box });
  await context.close();
  checks.push(`${size.name}: ${result.headline} (${result.rounds} ${result.rounds === 1 ? 'round' : 'rounds'}, the same match in the release build). The mat window shows "${title}" once and holds its last frame with Replay; "Final exchange" shows exactly the picture the release build shows, ${header.height} pixels lower, under the header; the toggle never moves, takes Enter and Space, and shows a whole focus ring.`);
}

async function finishedReducedMotion() {
  const context = await open({ saved: WINNER, reducedMotion: 'reduce' });
  await page.goto(`${base}/?studies=off&stancePlayer=legacy`);
  await press(navButton('Academy'));
  await stanceStage().waitFor();
  const result = await playToTheEnd({ techniqueName: WINNING_TECHNIQUE, expectToggle: true });
  assert.equal(result.playerWins, true, result.headline);
  const group = page.getByRole('group', { name: 'Match picture', exact: true });
  await group.waitFor();
  assert.equal((await log()).finishedWithoutToggle, 0);
  const pressed = () => group.getByRole('button').evaluateAll((list) => list.map((item) => item.getAttribute('aria-pressed')));
  assert.deepEqual(await pressed(), ['false', 'true'], 'reduced motion: a finished match opens on the final exchange, and the toggle is still there');
  assert.equal(await momentStage().count(), 0);
  assert.equal(await page.locator(`${MAT} .unity-unavailable .grappling-snapshot-stage`).count(), 1, 'the final exchange is what shows');
  assert.deepEqual(momentRequests, [], 'and nothing of the moment is fetched until it is asked for');
  // Asked for, the moment waits on its first frame for Play, like a technique clip.
  await press(group.getByRole('button', { name: 'Match result', exact: true }));
  const stage = momentStage(MATCH_WIN);
  await stage.waitFor();
  await stage.scrollIntoViewIfNeeded();
  await page.waitForFunction((selector) => document.querySelector(selector)?.readyState >= 1, MOMENT_VIDEO, { timeout: 15000 });
  await page.waitForTimeout(700);
  const state = await video();
  assert.deepEqual([state.paused, state.time, await texts(stage.locator('.unreal-clip-play'))], [true, 0, ['Play']], 'reduced motion: the moment waits on its first frame');
  assert.equal(await stage.locator('.unreal-clip-note').innerText(), 'Reduced motion is on; press Play when ready.');
  assert.equal(await stage.getAttribute('aria-describedby'), await stage.locator('.unreal-clip-note').getAttribute('id'));
  assert.equal(await fits(), true);
  await page.locator(MAT).scrollIntoViewIfNeeded();
  await capture('reduced-motion-result');
  await press(stage.getByRole('button', { name: 'Play', exact: true }));
  await untilEnded();
  assert.deepEqual(await texts(stage.locator('.unreal-clip-play')), ['Replay']);
  await context.close();
  checks.push(`${size.name}: with reduced motion a finished match opens on "Final exchange" with the toggle there; "Match result" waits on its first frame for Play and says why.`);
}

// The picture chosen for a finished match belongs to the match, not to the
// Academy screen: it is still the one showing after a visit to Training.
async function resultChoiceIsKept() {
  const context = await open({ saved: WINNER });
  await openArena('?studies=off');
  const result = await playToTheEnd({ techniqueName: WINNING_TECHNIQUE, expectToggle: true });
  assert.equal(result.playerWins, true, result.headline);
  const group = page.getByRole('group', { name: 'Match picture', exact: true });
  await group.waitFor();
  const pressed = () => group.getByRole('button').evaluateAll((list) => list.map((item) => item.getAttribute('aria-pressed')));
  const stage = momentStage(MATCH_WIN);
  const completedPass = async () => {
    const seen = await log();
    const path = fixtures.find((item) => item.moveId === MATCH_WIN && item.camera === 'side').video;
    assert.equal(seen.transport.some((entry) => entry.path.startsWith(`/assets/unreal-clips/${MATCH_WIN}/`) && entry.path !== path), false, 'the match result did not switch sources');
    return checkPlaySession(seen, path);
  };
  const visitTraining = async (leave) => {
    await press(leave);
    await techniquePanel().waitFor({ state: 'detached' });
    await press(navButton('Academy'));
    await group.waitFor();
  };
  await stage.waitFor();
  await stage.scrollIntoViewIfNeeded();
  await untilEnded();
  const firstPass = await completedPass();

  // The player chooses the final exchange, then leaves by the Academy's own "Open training" button
  // ("Your current match stays available.") and comes back.
  await press(group.getByRole('button', { name: 'Final exchange', exact: true }));
  await stage.waitFor({ state: 'detached' });
  await pictureReady();
  await painted();
  const chosen = await matPicture();
  await visitTraining(techniquePanel().getByRole('button', { name: 'Open training', exact: true }));
  assert.deepEqual(await pressed(), ['false', 'true'], 'back in the Academy, "Final exchange" is still the pressed choice');
  await pictureReady();
  await painted();
  await page.waitForTimeout(700);
  assert.equal(await momentStage().count(), 0, 'the match result does not take the picture back');
  assert.equal(await matPicture(), chosen, 'the final exchange shows as it was left');
  assert.deepEqual(await completedPass(), firstPass, 'and the match result clip did not play again');
  assert.equal(await fits(), true);

  // Chosen back, "Match result" is what shows after the next visit: the moment, once more from its start.
  await press(group.getByRole('button', { name: 'Match result', exact: true }));
  await stage.waitFor();
  await visitTraining(navButton('Training'));
  assert.deepEqual(await pressed(), ['true', 'false'], 'back in the Academy, "Match result" is still the pressed choice');
  await stage.waitFor();
  await stage.scrollIntoViewIfNeeded();
  await untilEnded();
  assert.deepEqual(await texts(stage.locator('.unreal-clip-play')), ['Replay']);
  await context.close();
  checks.push(`${size.name}: the picture chosen for a finished match stays chosen through a visit to Training: "Final exchange" is still pressed and still the picture, and the match result clip does not play again; chosen back, "Match result" is what shows after the next visit.`);
}

async function resultCannotLoad() {
  const context = await open({ saved: WINNER, blocked: [`${MATCH_WIN}/fighter-side.mp4`, `${MATCH_WIN}/fighter-front.mp4`] });
  await openArena('?studies=off');
  const result = await playToTheEnd({ techniqueName: WINNING_TECHNIQUE, expectToggle: false });
  assert.equal(result.playerWins, true, result.headline);
  await page.locator(`${MAT} .unity-unavailable .grappling-snapshot-stage`).waitFor({ timeout: 15000 });
  await page.waitForFunction((selector) => !document.querySelector(`${selector} .mat-window-header`) && !document.querySelector(`${selector} [data-kind="moment"]`), MAT, { timeout: 15000 });
  await pictureReady();
  assert.equal(await page.locator(`${MAT} > *`).count(), 1, 'a moment that cannot load leaves the final exchange alone in the mat window, with no toggle');
  await context.close();
  checks.push(`${size.name}: when neither view of the match result can load, the toggle goes and the final exchange shows, as in the release build.`);
}

// ---- The narrowest phone ----

// At 320 pixels the greeting and the header of a finished match still fit:
// nothing scrolls sideways, and both choices are whole and easy to tap.
async function narrowPhone() {
  const context = await open({ saved: WINNER });
  await openArena('?studies=off');
  await press(button('START'));
  await momentStage(MATCH_GREETING).locator('canvas[data-ready="true"]').waitFor();
  assert.equal(await fits(), true, 'the greeting fits a 320 pixel phone');
  assert.ok((await momentStage().getByRole('button', { name: 'Skip', exact: true }).boundingBox()).height >= 44, 'Skip is easy to tap');
  await momentStage().scrollIntoViewIfNeeded();
  await capture('greeting');
  // The match goes on while the greeting is on screen, and one exchange ends it.
  await press(technique(WINNING_TECHNIQUE));
  await page.locator('.sequence-panel .order-stack').waitFor();
  await press(button('Submit sequence'));
  await page.locator('.arena-outcome[data-finished="true"]').waitFor();
  const group = page.getByRole('group', { name: 'Match picture', exact: true });
  await group.waitFor();
  const stage = momentStage(MATCH_WIN);
  await stage.waitFor();
  const measure = () => page.locator(MAT).evaluate((mat) => {
    const inside = (element) => { const [box, around] = [element.getBoundingClientRect(), mat.getBoundingClientRect()]; return box.left >= around.left && box.right <= around.right; };
    return [...mat.querySelectorAll('.mat-view-toggle button')].map((item) => ({ label: item.textContent, height: Math.round(item.getBoundingClientRect().height), whole: item.scrollWidth <= item.clientWidth, inside: inside(item) }));
  });
  const whole = [{ label: 'Match result', whole: true, inside: true }, { label: 'Final exchange', whole: true, inside: true }];
  const choices = await measure();
  assert.deepEqual(choices.map(({ label, whole: fitsItsBox, inside }) => ({ label, whole: fitsItsBox, inside })), whole, `both choices are whole at 320 pixels (${JSON.stringify(choices)})`);
  for (const choice of choices) assert.ok(choice.height >= 44, `${choice.label} is easy to tap (${choice.height})`);
  assert.equal(await fits(), true, 'the match result fits a 320 pixel phone');
  await stage.scrollIntoViewIfNeeded();
  await untilEnded();
  for (const item of await stage.getByRole('button').all()) assert.ok((await item.boundingBox()).height >= 44, 'the stage\'s controls are easy to tap');
  await page.locator(MAT).scrollIntoViewIfNeeded();
  await capture(`${MATCH_WIN}-result`);
  await press(group.getByRole('button', { name: 'Final exchange', exact: true }));
  await stage.waitFor({ state: 'detached' });
  await pictureReady();
  await painted();
  assert.deepEqual((await measure()).map(({ label, whole: fitsItsBox, inside }) => ({ label, whole: fitsItsBox, inside })), whole);
  assert.equal(await fits(), true, 'the final exchange fits a 320 pixel phone');
  await page.locator(MAT).scrollIntoViewIfNeeded();
  await capture(`${MATCH_WIN}-final-exchange`, { atRest: true });
  layouts.push({ check: 'narrow phone', size: size.name, viewport: page.viewportSize(), choices });
  await context.close();
  checks.push(`${size.name}: at 320 pixels the greeting and the finished match's header fit with nothing scrolling sideways; "Match result" and "Final exchange" are whole and ${Math.min(...choices.map((choice) => choice.height))} pixels high.`);
}

try {
  // The release build's checks are written for what is published: the greeting's side view,
  // and no end-of-match moment. Any other match moment file in the real list stops the suite,
  // also one the game does not show yet (a front view), until these checks follow it.
  const live = UNREAL_CLIPS.filter((clip) => isMatchMoment(clip.moveId)).map((clip) => `${clip.moveId}/${clip.performerSide}-${clip.camera}`);
  assert.deepEqual(live, [`${MATCH_GREETING}/fighter-side`], `the published match moment clips are not the ones this suite checks (${live.join(', ')}): check them here against the real files`);
  fixtures = MATCH_MOMENT_IDS.flatMap(fixtureClips);
  bundles = { moments: await buildBundle('moments', fixtures) };
  checks.push(`A test bundle was built with VITE_COMBAT_ENGINE=unity, relabelling the published standing-stance files as ${MATCH_MOMENT_IDS.join(', ')} (${IDLE_CLIP.frames} frames, ${FIXTURE_SECONDS} seconds, side and front).`);
  bundle = bundles.moments;
  base = await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  for (size of SIZES) {
    await personalizedGreeting();
    await greetingScopes();
    await unavailableGreeting();
    await delayedMiddlePose();
    // A win, on the release default: the final exchange is the position picture under Unity's note.
    await finishedMatch({ id: MATCH_WIN, saved: WINNER, techniqueName: WINNING_TECHNIQUE, expectWin: true });
    // A loss, with position pictures only, against the third rival.
    await finishedMatch({ id: MATCH_LOSS, saved: ROOKIE, techniqueName: LOSING_TECHNIQUE, rival: STRONG_RIVAL, search: '?engine=snapshot', expectWin: false });
    await resultChoiceIsKept();
    await finishedReducedMotion();
    await resultCannotLoad();
  }
  // The narrowest phone the site is laid out for.
  size = NARROW;
  await narrowPhone();

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every file must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, layouts, images: images.length, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) report.lastPageEvents = await log().catch(() => null);
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true, timeout: 10000 }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, layouts, images, pageErrors: errors, consoleErrors, runnerErrors: runner.errors, expectedConsoleErrors, failedResponses });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
}
