// Verifies the Unreal position still in the built site in a real browser: where
// it appears (Training and Academy), where the classic picture stays, that
// each athlete is painted in their own gi and belt colors exactly as the layer
// arithmetic says, that a missing layer falls back to the classic picture, and
// that the page fits phones. It checks still images composited by the browser
// and the close-up videos under Grip types in the Lab.
// It does not run Unreal or any stream.
//
// While a still is held back (HELD_UNREAL_POSITION_STILLS in
// src/unreal/positionStills.js) there is no still on the page to inspect. The
// suite checks the animated dojo and the classic illustrations used in its
// place. The stance animation can reuse individual wardrobe layers.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { HELD_UNREAL_POSITION_STILLS, findUnrealPositionStill } from '../src/unreal/positionStills.js';
import { studioUrl } from '../src/unreal/studioTexture.js';
import { defaultNpcs } from '../src/storage.js';
import { runnerNetwork } from './runner_network.mjs';
import { selectStandingStill } from './standing_animation_browser.mjs';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'unreal-position-still');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], expectedConsoleErrors = [], failedResponses = [], layouts = [], samples = [], stillRequests = [];
const runner = runnerNetwork('unreal-position-still');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'Still layers composited in desktop Chromium, with phone viewport emulation. No Unreal runtime, stream or physical device.' };
const STORAGE_KEY = 'jiuquest:v1';
const GRIP_LESSONS = [
  ['Gable Grip', 'gable-grip'],
  ['S-Grip', 's-grip'],
  ['Monkey Grip', 'monkey-grip', /opponent’s wrist with one hand.*thumb beside your index finger.*same side/i],
  ['Thumb Grip', 'thumb-grip', /four fingers.*thumb around the other side.*bat/i],
];
const WHITE = '#f8fbff', BLACK = '#151922';
const STILL = findUnrealPositionStill('standing');
const HELD = HELD_UNREAL_POSITION_STILLS.includes(STILL.position);
// The player: white jacket, black pants, so all four gi halves in the picture differ.
const PLAYER = { selectedFighterId: 'tinted', fighters: [{ id: 'tinted', name: 'Tinted', look: 'unreal', giTop: WHITE, giPants: BLACK }], npcs:defaultNpcs.map(npc=>({...npc,look:'unreal'})) };
const DESIGNED = { selectedFighterId: 'designed', fighters: [{ id: 'designed', name: 'Designed', gender: 'girl', hairStyle: 'braided top', skinTone: '#a86b4d', hairColor: '#3b251b', emblem: 'lion', giTop: '#1d7d68', giPants: WHITE }] };
// Places on the crouched standing still, as fractions of its width and height.
// Each gi-half and belt point is inside a bright patch of its own layer, away
// from the hem, the belt edges and the other athlete. The samples cover the
// lead's upper back and near thigh, the other's shoulder and near thigh, and
// the flat of each belt. The last is the lead athlete's cheek, which no color
// touches. They belong to this pose and crop: work them out again from the
// layers when the still is rebuilt. On the registered v4 pose, each
// fabric point has at least a 10-pixel margin where its layer is above 100
// and the other five are below 20. All six layers stay below 8 through a
// 20-pixel margin around the cheek.
const POINTS = {
  leadJacket: [0.29877, 0.32593], leadPants: [0.27222, 0.59444], leadBelt: [0.21049, 0.46019],
  otherJacket: [0.68642, 0.32685], otherPants: [0.75247, 0.59907], otherBelt: [0.77716, 0.41574],
  leadFace: [0.41790, 0.22222],
};
// The fitted head puts the same cheek 22 pixels back and 19 down on the 1620×1080 plate.
const PAINTED_POINTS = { ...POINTS, leadFace: [POINTS.leadFace[0] - 22 / 1620, POINTS.leadFace[1] + 19 / 1080] };
let browser, server, page, blockedLayer = null;

async function staticSite() {
  await stat(resolve(root, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
      const body = await readFile(file);
      const headers = { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
      // Match Pages' byte range support so the browser can seek in each grip video.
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

// A browser profile. `saved` is what a returning visitor already has on the device.
async function open(options, saved) {
  const context = await browser.newContext({ reducedMotion: 'reduce', deviceScaleFactor: 1, ...options });
  await enableFullCurriculum(context);
  if (saved) {
    await context.addInitScript(({ key, value }) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem(key, value);
    }, { key: STORAGE_KEY, value: JSON.stringify(saved) });
  }
  page = await context.newPage();
  // One context below removes a layer on purpose; its load error is expected.
  if (blockedLayer) await page.route(url => url.pathname === blockedLayer, (route) => route.abort());
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const entry = { text: message.text(), location: message.location() };
    if (!runner.take(entry)) (blockedLayer ? expectedConsoleErrors : consoleErrors).push(entry);
  });
  page.on('request', (request) => { const { pathname } = new URL(request.url()); if (pathname.startsWith('/assets/unreal-positions/')) stillRequests.push(pathname); });
  page.on('response', (response) => { if (response.status() >= 400) failedResponses.push({ url: response.url(), status: response.status() }); });
  return context;
}

const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const nav = async (name) => { await page.getByRole('button', { name, exact: true }).click(); };
const technique = async (name) => { await page.getByRole('button', { name: new RegExp(name) }).first().click(); };
const hex = (color) => [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16));
const near = (left, right, tolerance) => left.every((value, index) => Math.abs(value - right[index]) <= tolerance);
const box = async (locator) => { const found = await locator.boundingBox(); return { x: found.x, y: found.y, width: found.width, height: found.height }; };

async function capture(name) {
  const file = resolve(artifacts, `${name}.png`);
  const data = await page.screenshot({ path: file });
  images.push({ name, path: file, bytes: data.length });
}

async function overviewFaceoff() {
  const video = page.locator('.combat-card video');
  assert.equal(await video.getAttribute('src'), '/assets/home/faceoff.mp4');
  assert.equal(await video.getAttribute('poster'), '/assets/home/faceoff-poster.webp');
}

async function checkLabLayout() {
  const viewport = page.viewportSize();
  const lab = page.locator('.grappling-position-lab');
  const [top, bottom, limit] = await lab.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
    return [rect.top, rect.bottom, nav.width > innerWidth / 2 ? nav.top : innerHeight];
  });
  assert.ok(top >= 0 && bottom <= limit + 1, `Lab fits at ${viewport.width}×${viewport.height} (${top} to ${bottom}, limit ${limit})`);
  assert.ok(await fits(), 'All choices fit the page width');
}

// At the hold, only the two forearms should reach the frame edges. The
// hands are warm-toned against a blue background, even in the shaded areas.
async function checkGripEdges(media, slug, label) {
  const edges = await media.evaluate(el => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
    const hasSkin = (x, y, width, height) => {
      const { data } = ctx.getImageData(x, y, width, height);
      return data.some((red, i) => i % 4 === 0 && red > data[i + 2] + 12);
    };
    return {
      left: hasSkin(0, 0, 3, 120), right: hasSkin(157, 0, 3, 120),
      top: hasSkin(0, 0, 160, 3), bottom: hasSkin(0, 117, 160, 3),
    };
  });
  const top = slug === 'monkey-grip';
  const bottom = slug === 'thumb-grip';
  assert.deepEqual(edges, { left: !top && !bottom, right: true, top, bottom }, slug + ' ' + label + ' framing');
}

// Points on either side of the ankle and heel outlines in the 1448 × 1086 artwork.
const LAB_FOOT_SAMPLES = {
  standing: { foot: [[929, 896], [976, 896], [986, 942], [921, 951]], mat: [[993, 942], [921, 959]] },
  kneeling: { foot: [[125, 840], [1320, 833]], mat: [[121, 832], [170, 927], [1290, 929]] },
  'side-top': { foot: [[219, 248], [168, 486]], mat: [[219, 255], [168, 492]] },
  'turtle-top': { foot: [[120, 839], [1304, 824]], mat: [[99, 747], [1304, 830]] },
};

// Sample the grip, wrist and nearby negative space in the 1448 × 1086 artwork.
const LAB_HAND_SAMPLES = {
  standing: { hand: [[740, 395], [768, 470], [798, 451]], gap: [[727, 385], [771, 404]] },
  kneeling: { hand: [[735, 556], [754, 574], [778, 637]], gap: [[713, 542], [745, 555]] },
  'guard-top': { hand: [[930, 599], [958, 643]], gap: [[936, 599], [959, 637]] },
  'half-guard-top': { hand: [[1067, 375], [1008, 517]], gap: [[995, 519]] },
  'side-top': {
    hand: [[1052, 640], [1124, 574], [1148, 614], [1165, 611], [1182, 622], [1158, 635], [1163, 662]],
    gap: [[1135, 591], [1175, 616], [1180, 638], [1170, 659]],
  },
  'mount-top': { hand: [[1097, 589], [1138, 646]], gap: [[1122, 596], [1145, 646]] },
  'back-control': { hand: [[597, 377], [653, 343], [647, 472], [734, 418]] },
  'turtle-top': { hand: [[481, 823], [524, 889], [616, 877]], gap: [[482, 846], [527, 895]] },
};

// Hit the outer contours of both athletes and the openings between them.
// A point on either side catches both clipped artwork and remnants of the original mat.
const LAB_OUTLINE_SAMPLES = {
  standing: { body: [[607, 178], [591, 203], [500, 394], [454, 433]], background: [[573, 423], [439, 511], [883, 760], [1145, 735]] },
  kneeling: { body: [[623, 260], [857, 289], [613, 181]], background: [[522, 155], [534, 152]] },
  'guard-top': { body: [[739, 48], [1148, 692], [512, 932]], background: [[780, 195], [548, 914]] },
  'half-guard-top': { body: [[1117, 156], [985, 502], [917, 549]], background: [[900, 547], [1071, 132]] },
  'side-top': { body: [[1084, 223], [1088, 388], [867, 142]], background: [[1115, 210], [571, 517], [538, 524]] },
  'mount-top': { body: [[940, 70], [986, 290], [1175, 700]], background: [[240, 511], [214, 560], [1028, 226]] },
  'back-control': { body: [[427, 27], [501, 126], [700, 216]], background: [[980, 554], [321, 85]] },
  'turtle-top': { body: [[1034, 206], [1180, 449], [1208, 886]], background: [[1006, 296], [1179, 459]] },
};

// Each Lab pose keeps its own athletes, framed against the same studio as the player.
async function labStudioPictures() {
  await nav('Lab');
  const viewer = page.locator('.position-lab-viewer');
  const picture = viewer.getByRole('img', { name: 'Standing. Balanced grips.', exact: true });
  await picture.waitFor();
  await picture.evaluate(image => image.decode());
  assert.match(await picture.getAttribute('src'), /\/01-standing(?:-[\w-]+)?\.webp$/);
  assert.equal(await viewer.locator('.unreal-position-still, canvas.snapshot-canvas').count(), 0);
  const options = page.locator('.position-lab-option');
  assert.equal(await options.count(), 8);
  assert.equal(await page.locator('.position-lab-note, .position-lab-feedback').count(), 0);
  const scene = viewer.locator('.position-lab-scene[data-setting="indoor-dojo"]');
  const seen = new Set();
  for (const option of await options.all()) {
    await option.click();
    const wall = scene.locator('.position-lab-wall');
    await wall.evaluate(image => image.decode());
    assert.equal(await wall.getAttribute('src'), studioUrl);
    assert.ok((await scene.locator('.position-lab-floor').evaluate(el => getComputedStyle(el).backgroundImage)).includes(studioUrl));
    const pair = scene.locator('.position-lab-image');
    await pair.evaluate(image => image.decode());
    assert.match(await pair.evaluate(image => getComputedStyle(image).clipPath), /^url\(/);
    assert.ok(await scene.locator('clipPath[clipPathUnits="objectBoundingBox"] path').evaluate(path => path.getTotalLength() > 0));
    const view = await scene.getAttribute('data-view');
    const missed = await scene.locator('clipPath path').evaluate((path, samples) => {
      // isPointInFill uses fill-rule, which can fill the cutouts between the arms.
      const ctx = document.createElement('canvas').getContext('2d');
      const outline = new Path2D(path.getAttribute('d'));
      const rule = getComputedStyle(path).clipRule;
      const inside = ([x, y]) => ctx.isPointInPath(outline, x, y, rule);
      const { body, hand, foot = [], background, gap = [], mat = [] } = samples;
      return {
        clipped: [...body, ...hand, ...foot].filter(point => !inside(point)),
        excess: [...background, ...gap, ...mat].filter(inside),
      };
    }, { ...LAB_OUTLINE_SAMPLES[view], ...LAB_HAND_SAMPLES[view], ...LAB_FOOT_SAMPLES[view] });
    assert.deepEqual(missed, { clipped: [], excess: [] }, view + ' athlete outlines');
    const neutral = ['standing', 'kneeling'].includes(view);
    assert.equal(await page.locator('.position-lab-role').count(), neutral ? 0 : 1);
    await checkLabLayout();
    const panels = scene.locator('.reference-belt-panels');
    await panels.waitFor();
    assert.equal(await panels.getAttribute('data-position'), view);
    assert.deepEqual(await panels.evaluate(c => [c.width,c.height]), [1448,1086]);
    assert.equal(await panels.evaluate(c => getComputedStyle(c).clipPath), await pair.evaluate(p => getComputedStyle(p).clipPath));
    const [imageBox, panelBox] = await Promise.all([pair.boundingBox(), panels.boundingBox()]);
    for (const axis of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(imageBox[axis] - panelBox[axis]) < 1, view + ' belt overlay ' + axis);
    }
    seen.add(view);
  }
  assert.equal(seen.size, 8);
  await page.getByRole('button', { name: 'Opponent on top' }).click();
  const grips = page.getByRole('region', { name: 'Grip types' });
  const video = viewer.locator('video');
  assert.equal(await grips.getByRole('button').count(), GRIP_LESSONS.length);
  assert.equal(await video.count(), 0);
  for (const [name, slug, cue] of GRIP_LESSONS) {
    const option = grips.getByRole('button', { name, exact: true });
    await option.locator('img').evaluate(image => image.decode());
    assert.equal(await option.locator('img').getAttribute('src'), `/assets/grips/${slug}.webp`);
    await checkGripEdges(option.locator('img'), slug, 'thumbnail');
    await option.click();
    await viewer.getByRole('heading', { name, exact: true }).waitFor();
    assert.equal(await option.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.position-lab-option[aria-pressed="true"], .position-lab-role').count(), 0);
    assert.equal(await video.getAttribute('src'), `/assets/grips/${slug}.mp4`);
    assert.equal(await video.getAttribute('poster'), `/assets/grips/${slug}.webp`);
    const tip = await viewer.locator('.position-lab-observation p').innerText();
    if (cue) assert.match(tip, cue);
    if (slug === 'monkey-grip') assert.doesNotMatch(tip, /your own wrist|other hand|both grips/i);
    assert.ok((await video.getAttribute('aria-label')).includes(tip));
    await page.waitForFunction(() => document.querySelector('.position-lab-viewer video')?.videoWidth > 0);
    assert.ok(await video.evaluate(v => v.paused && v.muted && v.loop && v.playsInline && v.playbackRate === 1),
      'Reduced motion waits for Play and each grip starts at normal speed');
    await viewer.getByRole('button', { name: 'Play grip', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.position-lab-viewer video')?.currentTime > 0);
    await viewer.getByRole('button', { name: 'Pause grip' }).click();
    const locked = await video.evaluate(v => String(Math.round(v.duration * 50) / 100));
    await viewer.getByRole('slider', { name: 'Review grip' }).fill(locked);
    await page.waitForFunction(() => {
      const v = document.querySelector('.position-lab-viewer video');
      return v.paused && !v.seeking && Math.abs(v.currentTime - v.duration / 2) < 0.02;
    });
    await checkGripEdges(video, slug, 'midpoint');
    await capture(`lab-${slug}`);
    await viewer.getByRole('button', { name: 'Half speed' }).click();
    assert.equal(await video.evaluate(v => v.playbackRate), 0.5);
    await viewer.getByRole('button', { name: 'Replay grip' }).click();
    await viewer.getByRole('button', { name: 'Pause grip' }).waitFor();
    assert.ok(await video.evaluate(v => v.currentTime < v.duration / 2));
  }
  await options.last().click();
  assert.equal(await page.getByRole('button', { name: 'Opponent on top' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await video.count(), 0);
  await grips.getByRole('button', { name: 'S-Grip' }).click();
  await viewer.locator('.position-lab-reset').click();
  await picture.waitFor();
  assert.equal(await video.count(), 0);
  checks.push('All grip close-ups play independently, support review at half speed and preserve position roles until reset.');
}

async function phoneGrip(viewport) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await nav('Lab');
  if (viewport.width === 390) {
    await page.locator('.position-lab-image').evaluate(image => image.decode());
    await page.evaluate(() => document.fonts.ready);
    await checkLabLayout();
    await page.locator('.position-lab-option').last().tap();
    await checkLabLayout();
    await page.locator('.position-lab-role button').last().tap();
    await checkLabLayout();
  }
  for (const [name, slug] of GRIP_LESSONS) {
    const grip = page.getByRole('button', { name, exact: true });
    assert.ok(await grip.evaluate(el => el.scrollWidth <= el.clientWidth), `${name} fits its button`);
    await grip.tap();
    await page.waitForFunction(id => {
      const video = document.querySelector('.grip-player video');
      return video?.src.endsWith(`/${id}.mp4`) && video.currentTime > 0.1;
    }, slug);
    if (viewport.width === 390) await checkLabLayout();
    const player = await box(page.locator('.grip-player'));
    const navBar = await box(page.locator('.bottom-nav'));
    assert.ok(player.y >= 0 && player.y + player.height <= navBar.y,
      `${name} and controls must fit above the navigation at ${viewport.width}px`);
    assert.ok(await fits());
    await page.getByRole('button', { name: 'Pause grip' }).tap();
    await capture(`lab-${slug}-${viewport.width}`);
  }
}

// The stage inside `scope` has settled on one picture and painted it.
async function settled(scope, picture) {
  await selectStandingStill(page);
  const stage = page.locator(`${scope} .grappling-snapshot-stage`);
  await page.waitForFunction(({ selector, wanted }) => {
    const element = document.querySelector(selector);
    return element?.dataset.ready === 'ready' && element.dataset.picture === wanted;
  }, { selector: `${scope} .grappling-snapshot-stage`, wanted: picture }, { timeout: 30000 });
  const [stills, canvases] = [await stage.locator('.unreal-position-still').count(), await stage.locator('canvas.snapshot-canvas').count()];
  assert.deepEqual([stills, canvases], picture === 'unreal' ? [1, 0] : [0, 1], `${picture} picture only`);
  return stage;
}

// What the still is made of, as the browser sees it.
async function inspect(stage) {
  const state = await stage.locator('.unreal-position-still').evaluate(async (element) => {
    const style = getComputedStyle(element);
    const base = element.querySelector('img');
    // The page asks for the base picture when the still first appears. Wait
    // for it to arrive before measuring it; a picture that fails still fails
    // the size check below.
    if (!base.complete) await new Promise((done) => { base.addEventListener('load', done, { once: true }); base.addEventListener('error', done, { once: true }); });
    const layers = [...element.querySelectorAll('.unreal-position-layer')].map((layer) => {
      const layerStyle = getComputedStyle(layer);
      return { name: layer.dataset.layer, image: layerStyle.backgroundImage, color: layerStyle.backgroundColor, blend: layerStyle.backgroundBlendMode, mix: layerStyle.mixBlendMode, opacity: layerStyle.opacity };
    });
    const rect = element.getBoundingClientRect();
    return { role: element.getAttribute('role'), label: element.getAttribute('aria-label'), isolation: style.isolation, ready: element.classList.contains('is-ready'), base: { src: new URL(base.currentSrc || base.src).pathname, natural: [base.naturalWidth, base.naturalHeight], opacity: getComputedStyle(base).opacity }, layers, aspect: rect.width / rect.height, width: rect.width };
  });
  assert.equal(state.role, 'img');
  assert.equal(state.isolation, 'isolate', 'layers add to the picture only, never to the page behind');
  assert.equal(state.ready, true);
  assert.deepEqual([state.base.src, state.base.natural, state.base.opacity], [STILL.layers.base, [STILL.width, STILL.height], '1']);
  assert.deepEqual(state.layers.map((layer) => layer.name), ['leadJacket', 'leadPants', 'leadBelt', 'otherJacket', 'otherPants', 'otherBelt']);
  for (const layer of state.layers) {
    assert.ok(layer.image.includes(STILL.layers[layer.name]), `${layer.name} paints its own file`);
    const belt = layer.name.endsWith('Belt');
    if (belt) assert.ok(layer.image.includes('data:image/svg+xml'), `${layer.name} includes its rank panel`);
    assert.deepEqual([layer.blend, layer.opacity], [belt ? 'multiply, normal' : 'multiply', '1']);
    assert.ok(['plus-lighter', 'screen'].includes(layer.mix), `${layer.name} is added to the picture (${layer.mix})`);
  }
  assert.ok(Math.abs(state.aspect - 1.5) < 0.01, `the picture is three to two (${state.aspect})`);
  return state;
}

// Average color of a small patch at each named place: what the browser painted,
// and what base + layer x color says it should be, read from the same files.
async function painted(stage, label) {
  const data = (await stage.locator('.unreal-position-still').screenshot()).toString('base64');
  const colors = await page.evaluate(async ({ data, points, paintedPoints, layers }) => {
    const pixelsOf = async (source) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      // A square patch around the point, `reach` screenshot pixels each way,
      // scaled so it covers the same part of the picture in every image.
      return ([x, y], reach) => {
        const half = Math.max(1, Math.round(reach * canvas.width / shotWidth));
        const pixels = context.getImageData(Math.round(x * canvas.width) - half, Math.round(y * canvas.height) - half, half * 2 + 1, half * 2 + 1).data;
        const sum = [0, 0, 0];
        for (let index = 0; index < pixels.length; index += 4) for (let channel = 0; channel < 3; channel += 1) sum[channel] += pixels[index + channel];
        return sum.map((value) => value / (pixels.length / 4));
      };
    };
    const probe = new Image();
    probe.src = `data:image/png;base64,${data}`;
    await probe.decode();
    const shotWidth = probe.naturalWidth;
    const shot = await pixelsOf(probe.src);
    const files = Object.fromEntries(await Promise.all(Object.entries(layers).map(async ([name, url]) => [name, await pixelsOf(url)])));
    return Object.fromEntries(Object.entries(points).map(([name, point]) => {
      // In compact Training, rounding a 5×5 patch to screenshot pixels can
      // cross the belt edge. Use the same 3×3 footprint for both sides of the comparison.
      const reach = name.endsWith('Belt') ? 1 : 2;
      return [name, {
        painted: shot(paintedPoints[name], reach).map(Math.round),
        base: files.base(point, reach),
        layers: Object.fromEntries(Object.keys(layers).filter((layer) => layer !== 'base').map((layer) => [layer, files[layer](point, reach)])),
      }];
    }));
  }, { data, points: POINTS, paintedPoints: PAINTED_POINTS, layers: STILL.layers });
  samples.push({ label, colors: Object.fromEntries(Object.entries(colors).map(([name, value]) => [name, value.painted])) });
  return colors;
}

// base + sum(layer x color), the arithmetic in src/unreal/positionStills.js.
function expected(sample, tints) {
  return sample.base.map((value, channel) => Math.min(255, Math.round(value + Object.entries(tints).reduce((sum, [layer, color]) => sum + sample.layers[layer][channel] * hex(color)[channel] / 255, 0))));
}

// Everything the still must do when it is shown.
async function stillShown(base) {
  // ---- Training, a player with the Unreal athlete ----
  const desktop = await open({ viewport: { width: 1440, height: 900 } }, PLAYER);
  await page.goto(`${base}/?studies=off`);
  await nav('Training');
  await technique('Guillotine choke');
  let stage = await settled('main', 'unreal');
  assert.equal(await stage.locator('.standing-idle-filter,.unreal-standing-shoulder').count(),0,'the registered v4 still uses its native upper body');
  const state = await inspect(stage);
  assert.match(state.label, /^Standing\. Both athletes are in a neutral position\. Rendered in Unreal Engine\. Each athlete wears their own gi and belt colors\. Your athlete has the face, hair and beard you chose\.$/);
  assert.match(await stage.locator('.snapshot-position').innerText(), /^Standing\s+Unreal Engine · your face, hair, gi and belt colors$/);
  const opponentName = (await stage.locator('.snapshot-athlete').nth(1).innerText()).split('\n')[0];
  const opponentKit = await stage.locator('.snapshot-athlete').nth(1).locator('.snapshot-kit i').evaluateAll((swatches) => swatches.map((swatch) => {
    const [red, green, blue] = getComputedStyle(swatch).backgroundColor.match(/\d+/g).map(Number);
    return `#${[red, green, blue].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  }));
  const colors = await painted(stage, 'training standing');
  // The player is the lead athlete on the left; the training partner is on the right.
  const tints = { leadJacket: WHITE, leadPants: BLACK, leadBelt: WHITE, otherJacket: opponentKit[0], otherPants: opponentKit[1], otherBelt: WHITE };
  for (const name of Object.keys(POINTS)) {
    const want = expected(colors[name], tints);
    assert.ok(near(colors[name].painted, want, 12), `${name}: painted ${colors[name].painted}, arithmetic ${want}`);
  }
  // The gi halves really are four different colors, and skin takes none of them.
  assert.ok(colors.leadJacket.painted[1] > 170 && colors.leadPants.painted[1] < 70, 'the player wears a white jacket over black pants');
  assert.ok(near(colors.leadFace.painted, colors.leadFace.base.map(Math.round), 8), 'skin is untouched by the gi colors');
  assert.notDeepEqual([opponentKit[0], opponentKit[1]], [WHITE, BLACK], `${opponentName} wears a different kit from the player`);
  // The arithmetic check above passes whatever the layers hold, as long as the
  // browser adds them. So check the layers themselves: each sample point lies in
  // its own layer and in no other, and no layer touches the cheek. A layer that
  // is swapped, emptied or misplaced fails here.
  for (const name of Object.keys(POINTS).filter((point) => point !== 'leadFace')) {
    const lit = colors[name].layers;
    assert.ok(lit[name][1] > 100, `${name}: its own layer is lit at its sample point (${Math.round(lit[name][1])})`);
    for (const layer of Object.keys(lit).filter((other) => other !== name)) assert.ok(lit[layer][1] < 20, `${name}: the ${layer} layer is dark at its sample point (${Math.round(lit[layer][1])})`);
  }
  assert.ok(Object.values(colors.leadFace.layers).every((value) => value[1] < 8), 'no gi or belt layer touches the cheek');
  layouts.push({ viewport: page.viewportSize(), where: 'training', still: await box(stage.locator('.unreal-position-still')) });
  await stage.scrollIntoViewIfNeeded();
  await capture('desktop-training-standing');
  checks.push('Training shows the Unreal standing picture for a standing technique, with the player and the partner each in their own jacket, pants and belt colors, matching the layer arithmetic; each sample point lies in its own layer and no other.');

  // Neither picture shows a rear clinch, so the still stands in as a general reference.
  await technique('Rear Takedown');
  stage = await settled('main', 'unreal');
  assert.match(await stage.locator('.snapshot-position').innerText(), /General reference · exact setup not pictured$/);
  assert.match((await inspect(stage)).label, /^General grappling reference\. The exact .+ setup is not pictured\./);
  // The classic picture shows the clinch grips, and every ground position, so those stay.
  for (const name of ['Body Fold Takedown', 'Americana Armlock']) {
    await technique(name);
    stage = await settled('main', 'classic');
    assert.doesNotMatch(await stage.locator('.snapshot-position').innerText(), /Unreal Engine/);
  }
  checks.push('A rear clinch uses the still as a labeled general reference; the clinch and ground positions keep the classic picture that shows them.');

  // ---- Overview teaser and the Lab ----
  await nav('Overview');
  await overviewFaceoff();
  await labStudioPictures();
  checks.push('Scenario Readiness shows the faceoff video and the Lab loads the standing grip exchange artwork.');

  // The headlock setup is available as a lesson. Matches begin standing.
  await page.goto(`${base}/?engine=snapshot`);
  await nav('Training');
  await technique('Standing headlock defense');
  stage = await settled('main', 'unreal');
  assert.match(await stage.locator('.snapshot-position').innerText(), /General reference · exact setup not pictured$/);
  await page.reload();
  await nav('Academy');
  await page.getByRole('button', { name: 'START', exact: true }).click();
  await page.locator('.combat-moves .combat-group').first().locator('button:not([disabled])').first().click();
  await page.locator('.sequence-panel .order-stack').waitFor();
  await page.getByRole('button', { name: 'Submit sequence', exact: true }).click();
  await page.locator('.arena-outcome').waitFor();
  // The exchange can settle anywhere. If both athletes are still on their feet
  // in a neutral stance, the settled picture must be the still.
  await page.locator('.mat-window .snapshot-position > span').first().waitFor();
  const settledLabel = (await page.locator('.mat-window .snapshot-position > span').first().innerText()).trim();
  if (settledLabel === 'Standing') {
    stage = await settled('.mat-window', 'unreal');
    assert.match(await stage.locator('.snapshot-round').innerText(), /^Exchange 1 settled$/);
    await stage.getByRole('button', { name: 'Review the settled position', exact: true }).click();
    stage = await settled('.mat-window', 'unreal');
    await inspect(stage);
    await stage.scrollIntoViewIfNeeded();
    await capture('desktop-arena-settled');
  }
  report.arenaSettled = { label: settledLabel, stillChecked: settledLabel === 'Standing' };
  checks.push('The standing headlock lesson uses the general reference. A standing Academy outcome uses the still and Review repaints it.');
  await desktop.close();
  for (const url of Object.values(STILL.layers)) assert.ok(stillRequests.includes(url),'the personalized standing picture requested '+url);

  // ---- A fighter designed before the look selector now uses the personalized Unreal scene ----
  stillRequests.length = 0;
  const designed = await open({ viewport: { width: 1440, height: 900 } }, DESIGNED);
  await page.goto(`${base}/?studies=off`);
  await overviewFaceoff();
  await nav('Training');
  await technique('Guillotine choke');
  await selectStandingStill(page);
  stage = page.locator('main .grappling-snapshot-stage[data-picture="unreal"][data-ready="ready"]');
  const custom = stage.locator('canvas.snapshot-canvas');
  assert.ok(await custom.evaluate(canvas => canvas.toDataURL().length > 10000), 'the custom skin tone is rendered in the standing scene');
  const [fighter] = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).fighters, STORAGE_KEY);
  assert.deepEqual([fighter.look, fighter.athleteFace, fighter.athleteSkinTone], ['unreal', 'tuya', '#a86b4d']);
  checks.push('A returning player’s customized fighter uses the Unreal standing scene with her saved skin tone.');
  await designed.close();

  // ---- A layer that cannot load ----
  blockedLayer = STILL.layers.otherPants;
  const broken = await open({ viewport: { width: 1440, height: 900 } }, PLAYER);
  await page.goto(`${base}/?studies=off`);
  await overviewFaceoff();
  await page.getByRole('button', { name: 'Play faceoff' }).click();
  await page.waitForFunction(() => document.querySelector('.combat-card video')?.currentTime > 0);
  await nav('Training');
  await technique('Guillotine choke');
  stage = await settled('main', 'classic');
  assert.match(await stage.locator('.snapshot-position').innerText(), /^Standing\s+Classic art · your gi colors, hair color and a similar haircut$/);
  checks.push('If any layer cannot load, the stage shows the classic picture, never a half-colored athlete.');
  await broken.close();
  blockedLayer = null;

  // ---- Phones ----
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true }, PLAYER);
    await page.goto(`${base}/?studies=off`);
    await nav('Training');
    await technique('Guillotine choke');
    stage = await settled('main', 'unreal');
    const phoneState = await inspect(stage);
    assert.equal(await fits(), true, `${viewport.width}-pixel Training must not scroll sideways`);
    assert.ok(phoneState.width >= viewport.width * 0.75, `the picture uses most of the phone's width (${Math.round(phoneState.width)})`);
    const phoneColors = await painted(stage, `${viewport.width}px`);
    assert.ok(phoneColors.leadJacket.painted[1] > 170 && phoneColors.leadPants.painted[1] < 70, 'the colors hold at phone size');
    layouts.push({ viewport, where: 'training', still: await box(stage.locator('.unreal-position-still')) });
    await stage.scrollIntoViewIfNeeded();
    await capture(`phone-${viewport.width}`);
    await phoneGrip(viewport);
    await phone.close();
  }
  checks.push('At 390 and 320 pixels the picture fills the width, keeps its colors, and nothing scrolls sideways.');
}

// The standing animation and the classic illustrations must never offer the
// black-background standing picture, even when snapshots are requested.
async function stillHeldBack(base) {
  const desktop = await open({ viewport: { width: 1440, height: 900 } }, PLAYER);
  await page.goto(`${base}/?studies=off`);
  await nav('Training');
  await technique('Guillotine choke');
  let stage = page.locator('main [data-kind="stance"][data-setting="indoor-dojo"]');
  await stage.locator('canvas[data-ready="true"]').first().waitFor();
  assert.equal(await page.locator('main [aria-label="Standing view"], main .grappling-snapshot-stage').count(), 0);
  layouts.push({ viewport: page.viewportSize(), where: 'training', picture: await box(stage) });
  await stage.scrollIntoViewIfNeeded();
  await capture('desktop-training-standing');
  stillRequests.length = 0;
  // A rear clinch, where the still would have stood in as a general reference.
  await technique('Rear Takedown');
  stage = await settled('main', 'classic');
  assert.match(await stage.locator('.snapshot-position').innerText(), /General reference · exact setup not pictured$/);
  await nav('Overview');
  await overviewFaceoff();
  await labStudioPictures();
  checks.push('Training shows the dojo without a standing view switch, the Lab loads its own artwork and Scenario Readiness offers the faceoff video.');

  await page.goto(`${base}/?engine=snapshot`);
  await nav('Training');
  await technique('Guillotine choke');
  stage = await settled('main', 'classic');
  assert.match(await stage.locator('.snapshot-position').innerText(), /^Standing\s+Classic art · your gi colors, hair color and a similar haircut$/);
  await technique('Standing headlock defense');
  stage = await settled('main', 'classic');
  assert.match(await stage.locator('.snapshot-position').innerText(), /General reference · exact setup not pictured$/);
  assert.deepEqual(stillRequests, [], 'classic references do not download standing layers');
  await page.reload();
  await nav('Academy');
  await page.getByRole('button', { name: 'START', exact: true }).click();
  // The last reply is Defend Position. Both fighters stay on their feet.
  await page.evaluate(() => {
    const random = Math.random;
    Math.random = () => { Math.random = random; return 0.999999; };
  });
  await page.locator('.combat-moves button[data-move-id="arena-defend"]').click();
  const result = page.locator('.arena-outcome');
  assert.equal(await result.getAttribute('data-opponent-move'), 'arena-defend');
  assert.equal(await result.getAttribute('data-end-position'), 'standing');
  stage = page.locator('.mat-window [data-kind="stance"][data-setting="indoor-dojo"]');
  await stage.locator('canvas[data-ready="true"]').first().waitFor();
  assert.equal(await page.locator('.mat-window .grappling-snapshot-stage').count(), 0);
  await stage.scrollIntoViewIfNeeded();
  await capture('desktop-arena-settled');
  report.arenaSettled = { label: 'Standing', picture: 'dojo' };
  checks.push('Explicit snapshots use classic lesson illustrations. A mutual defense keeps the standing animation in Academy.');
  await desktop.close();
  stillRequests.length = 0;

  // ---- Phones ----
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true }, PLAYER);
    await page.goto(`${base}/?engine=snapshot`);
    await nav('Training');
    await technique('Guillotine choke');
    stage = await settled('main', 'classic');
    assert.equal(await fits(), true, `${viewport.width}-pixel Training must not scroll sideways`);
    const picture = await box(stage.locator('canvas.snapshot-canvas'));
    assert.ok(picture.width >= viewport.width * 0.75, `the picture uses most of the phone's width (${Math.round(picture.width)})`);
    layouts.push({ viewport, where: 'training', picture });
    await stage.scrollIntoViewIfNeeded();
    await capture(`phone-${viewport.width}`);
    await phoneGrip(viewport);
    await phone.close();
  }
  checks.push('At 390 and 320 pixels the classic picture fills the width and nothing scrolls sideways.');
  assert.deepEqual(stillRequests, [], 'phone illustrations do not download standing layers');
  checks.push('Classic illustrations request no standing layers on desktop or phone.');
}

try {
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  report.stillHeldBack = HELD;
  if (HELD) await stillHeldBack(base);
  else await stillShown(base);

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every asset must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, layouts, samples, arenaSettled: report.arenaSettled, images: images.length, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true, timeout: 10000 }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, layouts, samples, images, pageErrors: errors, consoleErrors, runnerErrors: runner.errors, expectedConsoleErrors, failedResponses });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
}
