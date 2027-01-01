// Verifies the Unreal athlete in the built site in a real browser: the four
// still layers decode and are added together in the chosen gi and belt colors,
// the Fighter Creator shows only the choices the athlete can wear, saved
// fighters load with the right look, and the page fits phones. It checks still
// images composited by the browser. It does not run Unreal or any stream.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { UNREAL_ATHLETE } from '../src/unreal/athlete.js';
import { UNREAL_ATHLETE_FLOOR } from '../src/unreal/athleteFloor.js';
import { studioUrl } from '../src/unreal/studioTexture.js';
import unrealStancePictures from '../src/unreal/stancePictures.data.js';
import { UNREAL_STANCES } from '../src/unreal/stances.js';
import regions from '../src/assets/stance-ranks/regions.json' with { type: 'json' };
import { BELTS, beltColors, moves, promotionPaths } from '../src/data/curriculum.js';
import { createFighter } from '../src/storage.js';
import { runnerNetwork } from './runner_network.mjs';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'unreal-athlete');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], failedResponses = [], layouts = [], samples = [];
const runner = runnerNetwork('unreal-athlete');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'Still layers composited in desktop Chromium, with phone viewport emulation. No Unreal runtime, stream or physical device.' };
const STORAGE_KEY = 'jiuquest:v1';
const stock = createFighter({ id: 'stock' });
const stockRoster = { gusStarterApplied: true, selectedFighterId: stock.id, fighters: [stock] };
const NAVY = '#112a58', BLACK = '#151922';
const ASPECT = UNREAL_ATHLETE.width / UNREAL_ATHLETE.height;
// Places on the figure, as fractions of its width and height.
const POINTS = { face: [0.478, 0.08], chest: [0.48, 0.25], belt: [0.58, 0.43], thigh: [0.33, 0.63], shin: [0.67, 0.86] };
// A place on the mat beside the athlete's rear foot, as fractions of the figure's box.
const MAT = [0.06, 0.93];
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

// A browser profile. `saved` is what a returning visitor already has on the device.
async function open(options, saved) {
  const context = await browser.newContext({ reducedMotion: 'reduce', deviceScaleFactor: 1, ...options });
  if (saved) {
    await context.addInitScript(({ key, value }) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem(key, value);
    }, { key: STORAGE_KEY, value: JSON.stringify(saved) });
  }
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() !== 'error') return; const entry = { text: message.text(), location: message.location() }; if (!runner.take(entry)) consoleErrors.push(entry); });
  page.on('response', (response) => { if (response.status() >= 400) failedResponses.push({ url: response.url(), status: response.status() }); });
  return context;
}

const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const nav = async (name) => { await page.getByRole('button', { name, exact: true }).click(); };
const stage = () => page.locator('.profile-stage .profile-art');
const stageFigure = () => page.locator('.profile-stage .unreal-athlete-stage-figure');
async function unrealOnly() {
  const panel = page.locator('.builder-panel');
  await panel.locator('.athlete-head-picker').waitFor();
  assert.equal(await panel.locator('.fighter-look-picker, option[value="classic"]').count(), 0);
  assert.equal(await panel.getByRole('button', { name: /^(Classic\b|Unreal athlete\b|Gender:)/i }).count(), 0);
  assert.equal(await panel.getByRole('combobox', { name: /^(Fighter look|Hair Style|Facial hair)$/i }).count(), 0);
}
const swatch = (label, color) => page.getByRole('button', { name: `${label}: ${color}`, exact: true });
const savedState = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const stanceField = () => page.locator('.builder-panel .field').filter({ hasText: 'Fighting Stance' });
async function checkStancePlacement(sideBySide) {
  const colors = await page.locator('.gi-colors').boundingBox();
  const stance = await stanceField().locator('.image-select-trigger').boundingBox();
  assert.ok(stance.x >= 0 && stance.x + stance.width <= page.viewportSize().width, 'stance picker fits on screen');
  if (sideBySide) {
    assert.ok(stance.x >= colors.x + colors.width && stance.y < colors.y + colors.height &&
      stance.y + stance.height > colors.y, 'Fighting Stance sits to the right of both gi colors');
  } else {
    assert.ok(stance.y >= colors.y + colors.height, 'Fighting Stance follows the gi colors on phones');
  }
}
const stancePicture = (stance) => unrealStancePictures.find((picture) => picture.stance === stance);
async function stancePortrait(card) {
  const layer = card.locator('.stance-card-portrait[style*="blob:"]');
  await layer.waitFor({ state: 'visible' });
  const portrait = await layer.evaluate(async (element) => {
    const image = new Image();
    image.src = getComputedStyle(element).backgroundImage.slice(4, -1).replace(/^["']|["']$/g, '');
    await image.decode();
    // Compare thumbnail pixels, since different blob URLs could hold identical renders.
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const red = pixels.reduce((sum, value, i) => sum + (i % 4 === 0 ? value : 0), 0) / (pixels.length / 4);
    return { src: image.src, size: [image.naturalWidth, image.naturalHeight], pixels: canvas.toDataURL(), red };
  });
  assert.deepEqual(portrait.size, [480, 600]);
  return portrait;
}
async function stanceRanks(belt, stripes, count) {
  const cards = stanceField().locator('.stance-card-art');
  assert.equal(await cards.count(), count);
  const layers = await Promise.all(UNREAL_STANCES.map(async ({ id, picture }) => {
    const png = await readFile(new URL('../src/assets/stance-ranks/' + id + '.png', import.meta.url));
    return [picture, { crop: regions[id], src: 'data:image/png;base64,' + png.toString('base64') }];
  }));
  // The ranked image must contain the full-resolution cloth and surrounding
  // gi before the picker scales it. A separately scaled overlay leaves a seam.
  await cards.locator('.stance-card-rank[style*="blob:"]').nth(count - 1).waitFor({ state:'attached' });
  const errors = await cards.evaluateAll(async (elements, { layers, row, stripes }) => Promise.all(elements.map(async card => {
    const base = card.querySelector('img');
    const { crop:[x,y,w,h], src } = layers[new URL(base.src).pathname];
    const atlas = new Image(), actual = new Image();
    atlas.src = src;
    actual.src = getComputedStyle(card.querySelector('.stance-card-rank')).backgroundImage.slice(5,-2);
    await Promise.all([base.decode(), atlas.decode(), actual.decode()]);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently:true });
    ctx.drawImage(base, -x, -y);
    ctx.drawImage(atlas, stripes*w, row*h, w, h, 0, 0, w, h);
    const expected = ctx.getImageData(0,0,w,h).data;
    ctx.drawImage(actual, -x, -y);
    const pixels = ctx.getImageData(0,0,w,h).data;
    return pixels.filter((v,i) => Math.abs(v - expected[i]) > 2).length;
  })), { layers: Object.fromEntries(layers), row: BELTS.indexOf(belt), stripes });
  assert.deepEqual(errors, Array(count).fill(0), belt + ' ' + stripes + ' stance edges and tape');
}
const heroArt = () => page.locator('.hero-stage').evaluate((element) => getComputedStyle(element).backgroundImage);
const formLabels = () => page.evaluate(() => ({
  fields: [...document.querySelectorAll('.builder-panel .field > span:first-child')].map((label) => label.textContent),
  swatches: [...document.querySelectorAll('.builder-panel .swatch-row > span')].map((label) => label.textContent),
}));

async function capture(name, options = {}) {
  const file = resolve(artifacts, `${name}.png`);
  const data = await page.screenshot({ path: file, fullPage: true, ...options });
  images.push({ name, path: file, bytes: data.length });
}

// Every layer of one athlete has loaded, is in order, and blends by addition.
async function athleteReady(figure) {
  await figure.waitFor();
  // The athlete marks itself ready only when the body and all three gi layers have loaded.
  await figure.and(page.locator('.is-ready')).waitFor();
  await figure.locator('img').evaluate((image) => image.decode());
  await page.waitForFunction((element) => [element.querySelector('img'), ...element.querySelectorAll('.unreal-athlete-layer')].every((part) => getComputedStyle(part).opacity === '1'), await figure.elementHandle());
  const state = await figure.evaluate(async (element) => {
    const base = element.querySelector('img');
    const layers = [...element.querySelectorAll('.unreal-athlete-layer')];
    const decoded = await Promise.all(layers.map(async (layer) => {
      const image = new Image();
      image.src = getComputedStyle(layer).backgroundImage.match(/^url\("([^"]+)"\)/)[1];
      await image.decode();
      return [new URL(image.src).pathname, image.naturalWidth, image.naturalHeight];
    }));
    const box = element.getBoundingClientRect();
    return {
      base: [new URL(base.currentSrc).pathname, base.naturalWidth, base.naturalHeight],
      order: layers.map((layer) => layer.dataset.layer),
      decoded,
      blend: layers.map((layer) => [getComputedStyle(layer).backgroundBlendMode, getComputedStyle(layer).mixBlendMode]),
      isolation: getComputedStyle(element).isolation,
      role: element.getAttribute('role'),
      label: element.getAttribute('aria-label'),
      aspect: box.width / box.height,
    };
  });
  const size = [UNREAL_ATHLETE.width, UNREAL_ATHLETE.height];
  assert.deepEqual(state.base, [UNREAL_ATHLETE.layers.base, ...size]);
  assert.deepEqual(state.order, ['jacket', 'pants', 'belt']);
  assert.deepEqual(state.decoded, ['jacket', 'pants', 'belt'].map((name) => [UNREAL_ATHLETE.layers[name], ...size]));
  for (const [i, blend] of state.blend.entries()) {
    const belt = state.order[i] === 'belt';
    assert.deepEqual(blend, [belt ? 'multiply, normal' : 'multiply', 'plus-lighter'], 'the belt light covers the panel and stripes');
  }
  assert.equal(state.isolation, 'isolate', 'layers add to the athlete only, never to the page behind');
  assert.equal(state.role, 'img');
  assert.ok(state.label, 'the athlete has a text alternative');
  assert.ok(Math.abs(state.aspect / ASPECT - 1) < 0.01, `the athlete keeps its proportions (${state.aspect})`);
  return state;
}

// All four corners of the only emblem must land on actual jacket fabric.
async function fittedPatch(figure, emblem) {
  const mark = figure.locator('.athlete-gi-patch');
  assert.equal(await mark.count(), emblem === 'none' ? 0 : 1);
  if (emblem === 'none') return;
  const position = await mark.evaluate(async node => {
    const cloth = node.parentElement.querySelector('[data-layer="jacket"]');
    const load = async element => {
      const image = new Image();
      image.src = getComputedStyle(element).backgroundImage.replace(/^url\(["']?|["']?\)$/g, '');
      await image.decode();
      return image;
    };
    const [art, fabric] = await Promise.all([load(node), load(cloth)]);
    const canvas = document.createElement('canvas');
    canvas.width = fabric.width;
    canvas.height = fabric.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(fabric, 0, 0);
    const patch = node.getBoundingClientRect(), body = cloth.getBoundingClientRect();
    const covered = [patch.left, patch.right].every(x => [patch.top, patch.bottom].every(y =>
      ctx.getImageData((x - body.left) * canvas.width / body.width,
        (y - body.top) * canvas.height / body.height, 1, 1).data[0] > 32));
    return [node.dataset.garment, new URL(art.src).pathname, covered,
      patch.width > body.width * .07 && patch.width < body.width * .12 && getComputedStyle(node).opacity !== '0'];
  });
  assert.deepEqual(position, ['jacket', '/assets/emblems/' + emblem + '.png', true, true]);
}

// Average color of a small patch at each named place, read from what the browser painted.
async function painted(figure, label, points = POINTS) {
  const data = (await figure.screenshot()).toString('base64');
  const colors = await page.evaluate(async ({ data, points }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return Object.fromEntries(Object.entries(points).map(([name, [x, y, radius = 4]]) => {
      const size = 2 * radius + 1;
      const pixels = context.getImageData(Math.round(x * canvas.width) - radius, Math.round(y * canvas.height) - radius, size, size).data;
      const sum = [0, 0, 0];
      for (let index = 0; index < pixels.length; index += 4) for (let channel = 0; channel < 3; channel += 1) sum[channel] += pixels[index + channel];
      return [name, sum.map((value) => Math.round(value / (pixels.length / 4)))];
    }));
  }, { data, points });
  samples.push({ label, colors });
  return colors;
}

async function rankStudio() {
  await nav('Insights');
  const stage = page.locator('.progress-profile-art[data-setting="indoor-dojo"]');
  const wall = stage.locator('.rank-wall');
  await wall.evaluate(image => image.decode());
  assert.equal(await wall.getAttribute('src'), studioUrl);
  const mat = stage.locator('.rank-mat');
  assert.ok(await mat.evaluate((el, url) => el.offsetWidth > 0 && getComputedStyle(el).backgroundImage.includes(url), studioUrl));
  const figure = stage.locator('.unreal-athlete');
  await athleteReady(figure);
  await figure.locator('canvas[data-layer="arms"]').waitFor();
  // A shifted silhouette can leave the outer corner clear but cover the mat
  // beside the leg and inside the bent elbows. Sample the lower openings
  // just above the hands so the warm wooden wall stays out on desktop.
  // On phones the gaps can be just four pixels wide. A 3×3 sample avoids the sleeves.
  const matSamples = await painted(figure, 'Rank Path studio', {
    floor: [.08, .79], besideLeg: [.16, .73],
    leftElbow: [.29, .383, 1], rightElbow: [.695, .383, 1],
  });
  for (const [point, rgb] of Object.entries(matSamples)) {
    assert.ok(rgb[0] > 40 && rgb[2] > rgb[0], `studio visible at ${point}: ${rgb}`);
  }
  assert.ok(await fits(), 'the rank portrait fits with the rank details');
}

// The athlete stands on the tatami mat: the floor is in the stage once he shows,
// it is added to the stage with his outline cut out, and it lights the ground
// beside his feet. That none of it lies on him is what the thigh and shin
// colors show, above all in black pants.
async function onTheMat(label) {
  const floor = stage().locator('.unreal-athlete-floor');
  await floor.waitFor({ state: 'attached' });
  await page.waitForFunction((element) => getComputedStyle(element).opacity === '1', await floor.elementHandle());
  const state = await floor.evaluate(async (element) => {
    const style = getComputedStyle(element);
    const picture = new Image();
    picture.src = style.backgroundImage.replace(/^url\(["']?|["']?\)$/g, '');
    await picture.decode();
    return {
      surface: element.dataset.floor,
      hidden: element.getAttribute('aria-hidden'),
      blend: style.mixBlendMode,
      picture: [new URL(picture.src).pathname, picture.naturalWidth, picture.naturalHeight],
      cutOut: style.maskImage || style.webkitMaskImage,
      afterAthlete: Boolean(element.previousElementSibling?.previousElementSibling?.classList.contains('unreal-athlete-stage-figure')),
      onStage: element.parentElement.classList.contains('has-floor'),
    };
  });
  assert.equal(state.surface, UNREAL_ATHLETE_FLOOR.surface.id);
  assert.equal(state.hidden, 'true', 'the mat is decoration: the athlete keeps the text alternative');
  assert.equal(state.blend, 'plus-lighter', 'the mat only adds light to the black stage');
  assert.deepEqual(state.picture, [UNREAL_ATHLETE_FLOOR.picture.url, UNREAL_ATHLETE_FLOOR.picture.width, UNREAL_ATHLETE_FLOOR.picture.height]);
  assert.ok(state.cutOut.includes(UNREAL_ATHLETE_FLOOR.silhouette.url), `the athlete's outline is cut out of the mat (${state.cutOut})`);
  assert.ok(state.afterAthlete && state.onStage);
  const [outer, inner] = [await stage().boundingBox(), await stageFigure().boundingBox()];
  const data = (await stage().screenshot()).toString('base64');
  const mat = await page.evaluate(async ({ data, x, y }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(Math.round(x) - 4, Math.round(y) - 4, 9, 9).data;
    const sum = [0, 0, 0];
    for (let index = 0; index < pixels.length; index += 4) for (let channel = 0; channel < 3; channel += 1) sum[channel] += pixels[index + channel];
    return sum.map((value) => Math.round(value / (pixels.length / 4)));
  }, { data, x: inner.x - outer.x + inner.width * MAT[0], y: inner.y - outer.y + inner.height * MAT[1] });
  samples.push({ label, mat });
  assert.ok(mat[0] >= 50 && mat[0] - mat[2] >= 15, `${label}: the mat beside the athlete's feet is lit, and warm (${mat})`);
  return mat;
}

const near = (a, b, tolerance) => a.every((value, index) => Math.abs(value - b[index]) <= tolerance);
const bright = (color, floor) => color.every((value) => value >= floor);
const dark = (color, ceiling) => color.every((value) => value <= ceiling);

async function insideStage() {
  const [outer, inner] = [await stage().boundingBox(), await stageFigure().boundingBox()];
  assert.ok(inner.y >= outer.y - 1 && inner.y + inner.height <= outer.y + outer.height + 1, 'the whole athlete stands inside the stage');
  assert.ok(inner.x >= outer.x - 1 && inner.x + inner.width <= outer.x + outer.width + 1, 'the athlete is not cut off at the sides');
  return { stage: outer, figure: inner };
}

// The athlete's box must meet the black stage without a line of light down
// either side. Beside the head both are plain background, so each pixel column
// there should sit between its two neighbours.
async function noHairline(label) {
  const [outer, inner] = [await stage().boundingBox(), await stageFigure().boundingBox()];
  const data = (await stage().screenshot()).toString('base64');
  const worst = await page.evaluate(async ({ data, box }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const [top, bottom] = [Math.round(box.y + box.height * 0.02), Math.round(box.y + box.height * 0.12)];
    const column = (x) => {
      const pixels = context.getImageData(x, top, 1, bottom - top).data;
      let sum = 0;
      for (let index = 0; index < pixels.length; index += 4) sum += pixels[index] + pixels[index + 1] + pixels[index + 2];
      return sum / (bottom - top);
    };
    let worst = 0;
    for (const edge of [Math.round(box.x), Math.round(box.x + box.width)]) {
      for (let x = edge - 3; x <= edge + 3; x += 1) worst = Math.max(worst, Math.abs(column(x) - (column(x - 1) + column(x + 1)) / 2));
    }
    return worst;
  }, { data, box: { x: inner.x - outer.x, y: inner.y - outer.y, width: inner.width, height: inner.height } });
  samples.push({ label, edgeStep: Math.round(worst * 10) / 10 });
  assert.ok(worst <= 6, `${label}: a line of light shows at the edge of the athlete (${worst.toFixed(1)})`);
}

try {
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  // ---- A stock fighter on a desktop ----
  const desktop = await open({ viewport: { width: 1440, height: 1000 } }, stockRoster);
  await page.goto(`${base}/?engine=snapshot`);

  const heroAthlete = page.locator('.hero-stage.has-athlete .hero-athlete .unreal-athlete');
  await heroAthlete.locator('canvas[data-layer="arms"]').waitFor();
  for (const width of [1600, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    await athleteReady(heroAthlete);
    assert.doesNotMatch(await heroArt(), /standing_stance|side-control\.png/);
    const hero = await page.evaluate(() => {
      const right = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect().right; };
      const figure = document.querySelector('.hero-athlete .unreal-athlete').getBoundingClientRect();
      const stage = document.querySelector('.hero-stage').getBoundingClientRect();
      return {
        width: stage.width,
        words: Math.max(right(document.querySelector('.hero-content h1')), right(document.querySelector('.hero-content p')), document.querySelector('.hero-metrics').getBoundingClientRect().right),
        // The elbows span x=88 to x=831 in the 900-pixel Profile portrait.
        body: figure.x + figure.width * 88 / 900,
        insideRight: figure.x + figure.width * 831 / 900 <= stage.right,
      };
    });
    assert.ok(hero.body >= hero.words, `the headline, summary and totals stay clear of the athlete (${JSON.stringify(hero)})`);
    assert.equal(hero.insideRight, true, 'the athlete is not cut off at the right edge of the hero');
    assert.equal(await fits(), true);
    await capture(width === 1600 ? 'desktop-overview-hero' : 'desktop-overview-hero-narrow', { fullPage: false });
  }
  checks.push('Desktop Overview shows the active athlete clear of the title and stats on wide and narrow screens.');

  for (const width of [760, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.doesNotMatch(await heroArt(), /standing_stance/, 'the phone hero removes the two-fighter poster');
    await heroAthlete.waitFor({ state: 'visible' });
    const portrait = await page.locator('.hero-athlete').boundingBox();
    const figure = await heroAthlete.boundingBox();
    const title = await page.locator('.dashboard-kicker').boundingBox();
    assert.ok(Math.abs(figure.x + figure.width / 2 - portrait.x - portrait.width / 2) < 1, 'the selected athlete is centered');
    assert.ok(figure.y >= portrait.y && figure.y + figure.height * 855 / 1760 < portrait.y + portrait.height * .87,
      'both hands are visible above the portrait fade');
    assert.ok(portrait.y + portrait.height <= title.y, 'the portrait stays above the title');
    assert.ok(await fits(), `the ${width}px Overview fits the screen`);
    await capture(`phone-overview-hero-${width}`, { fullPage: false });
  }
  checks.push('At 760, 390 and 320 pixels Overview centers the fighter portrait above the title.');
  await nav('Lab');
  const labPortrait = page.locator('.position-lab-portrait');
  await labPortrait.locator('.is-ready canvas[data-layer="arms"]').waitFor();
  for (const width of [320, 390, 760, 1024, 1600]) {
    await page.setViewportSize({ width, height: 844 });
    const frame = await labPortrait.boundingBox();
    const figure = await labPortrait.locator('.unreal-athlete').boundingBox();
    const heading = await page.locator('.position-lab-header h1').boundingBox();
    assert.ok(figure.x >= frame.x && figure.x + figure.width <= frame.x + frame.width, 'both elbows fit the Lab portrait');
    assert.ok(figure.y >= frame.y && figure.y + figure.height * 855 / 1760 < frame.y + frame.height * .87,
      'both hands are visible above the Lab portrait fade');
    assert.ok(heading.x + heading.width <= frame.x && await fits(), `the ${width}px Lab heading fits beside the fighter`);
  }
  checks.push('The Lab header frames the selected fighter from head through hands on phones and desktops.');
  await page.setViewportSize({ width: 1440, height: 1000 });

  await nav('Profile');
  await page.getByRole('heading', { level: 1, name: 'Fighter Creator', exact: true }).waitFor();
  await unrealOnly();
  await athleteReady(stageFigure());
  assert.deepEqual(await formLabels(), { fields: ['Name', 'Country', 'Fighting Stance', 'Aura', 'Patch Emblem'], swatches: ['Hair Color', 'Skin Tone', 'Gi Jacket', 'Gi Pants'] });
  const patchField = page.locator('.builder-panel .field').filter({ hasText: 'Patch Emblem' });
  await fittedPatch(stageFigure(), 'triangle');
  await patchField.locator('.image-select-trigger').click();
  assert.deepEqual(await patchField.locator('.image-select-menu strong').allTextContents(),
    ['No Patch', 'Triangle', 'Lion', 'Wave', 'Star', 'Phoenix', 'Mountain']);
  await patchField.getByRole('option').filter({ hasText: 'No Patch' }).click();
  await fittedPatch(stageFigure(), 'none');
  // The full head editor is exercised in tools/test_unreal_athlete_heads.mjs.
  assert.equal(await page.locator('.builder-panel > .section-heading + .athlete-form + .athlete-head-picker').count(), 1,
    'Name and Country sit directly between the Fighter Creator heading and the appearance controls');
  const desktopLayout = await insideStage();
  assert.ok(desktopLayout.figure.height >= 480, 'the athlete is shown large beside the Fighter Creator');
  layouts.push({ viewport: page.viewportSize(), ...desktopLayout });
  assert.equal(await page.locator('.gi-colors-athlete').isVisible(), false, 'the small copy beside the swatches is for one-column pages only');
  checks.push('A stock fighter opens in the Fighter Creator as the Unreal athlete. Four 900 by 1760 layers decode, blend by addition and keep their proportions.');

  const white = await painted(stageFigure(), 'white gi, white belt');
  assert.ok(bright(white.chest, 180) && bright(white.thigh, 150) && bright(white.belt, 180), `a white gi and belt paint white (${JSON.stringify(white)})`);
  const whiteMat = await onTheMat('desktop, white gi');
  assert.ok(bright(white.shin, 150), `the pants stay white down to the shin, in front of the mat (${white.shin})`);
  checks.push('The athlete stands on the tatami mat: the pinned floor picture is added to the stage after him, with his outline cut out, and lights the ground beside his feet.');
  // White layers at sizes that land between whole pixels are where a seam would show.
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 1280, height: 933 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(viewport);
    await checkStancePlacement(true);
    await noHairline(`${viewport.width} by ${viewport.height}`);
  }
  const trigger = stanceField().locator('.image-select-trigger');
  const whitePortrait = await stancePortrait(trigger);
  await swatch('Gi Jacket', NAVY).click();
  const navy = await painted(stageFigure(), 'navy jacket, white pants');
  assert.ok(navy.chest[2] - navy.chest[0] >= 30 && navy.chest[0] <= 110, `the jacket turns navy (${navy.chest})`);
  assert.ok(near(navy.thigh, white.thigh, 6) && near(navy.belt, white.belt, 6), 'the jacket color leaves the pants and belt alone');
  await swatch('Gi Pants', BLACK).click();
  const black = await painted(stageFigure(), 'navy jacket, black pants');
  assert.ok(dark(black.thigh, 80), `the pants turn black (${black.thigh})`);
  assert.ok(dark(black.shin, 80), `black pants stay black in front of the mat: none of it shows through (${black.shin})`);
  assert.ok(near(await onTheMat('desktop, black pants'), whiteMat, 6), 'the gi colors never tint the mat');
  assert.ok(near(black.chest, navy.chest, 6) && near(black.belt, white.belt, 6), 'the pants color leaves the jacket and belt alone');
  assert.ok(near(black.face, white.face, 4) && near(navy.face, white.face, 4), 'gi colors never tint the face');
  assert.equal(await swatch('Gi Jacket', NAVY).getAttribute('aria-pressed'), 'true');
  await capture('desktop-navy-jacket-black-pants');
  checks.push('Choosing a jacket color and a pants color repaints only that garment; the belt and face are unchanged.');

  // The stance picker shows the Unreal athlete in each stance.
  const darkPortrait = await stancePortrait(trigger);
  assert.notEqual(darkPortrait.src, whitePortrait.src);
  assert.ok(darkPortrait.red < whitePortrait.red - 4, 'the stance preview visibly darkens with the navy jacket and black pants');
  const pictureIn = (locator) => locator.locator('img').evaluate((image) => {
    const box = image.getBoundingClientRect();
    return { src: new URL(image.currentSrc || image.src).pathname, natural: [image.naturalWidth, image.naturalHeight], shape: box.width / box.height };
  });
  assert.equal(await stanceField().locator('.image-select.unreal-stances').count(), 1);
  await page.waitForFunction(() => { const image = document.querySelector('.image-select.unreal-stances .image-select-trigger img'); return image?.complete && image.naturalWidth > 0; });
  const chosenStance = await pictureIn(trigger);
  assert.deepEqual([chosenStance.src, chosenStance.natural], [stancePicture('wrestling stance').src, [480, 600]]);
  assert.ok(Math.abs(chosenStance.shape - 0.8) < 0.03, `the stance picture keeps its four-by-five shape (${chosenStance.shape})`);
  await trigger.click();
  const stanceOptions = stanceField().getByRole('option');
  assert.equal(await stanceOptions.count(), unrealStancePictures.length);
  await stanceRanks('white', 0, unrealStancePictures.length + 1);
  const portraits = await Promise.all((await stanceOptions.all()).map(stancePortrait));
  assert.equal(new Set(portraits.map(({ pixels }) => pixels)).size, 5, 'five distinct personalized poses');
  const portraitFor = (stance) => portraits[unrealStancePictures.findIndex((picture) => picture.stance === stance)];
  assert.equal(darkPortrait.src, portraitFor('wrestling stance').src);
  assert.equal(await stanceOptions.filter({ hasText: /sumo base/i }).count(), 0);
  await page.waitForFunction(() => [...document.querySelectorAll('.image-select.unreal-stances .image-select-menu img')].every((image) => image.complete && image.naturalWidth > 0));
  assert.deepEqual(await stanceOptions.locator('img').evaluateAll((pictures) => pictures.map((picture) => new URL(picture.currentSrc || picture.src).pathname)), unrealStancePictures.map((picture) => picture.src));
  assert.equal(await stanceField().locator('.image-select-fighter').count(), 0, 'the Unreal picker shows no classic figure');
  await capture('desktop-stance-picker', { fullPage: false });
  await stanceOptions.filter({ hasText: 'Karate Stance' }).click();
  assert.equal((await pictureIn(trigger)).src, stancePicture('karate stance').src);
  assert.equal((await stancePortrait(trigger)).src, portraitFor('karate stance').src);
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key) ?? '{}').fighters?.[0]?.stance === 'karate stance', STORAGE_KEY);
  checks.push('The stance picker shows the Unreal athlete in each of the five stances, and the chosen stance is saved.');

  // The round portrait in the top bar shows the head-and-collar square.
  const portrait = page.locator('.fighter-select .mini-portrait');
  await athleteReady(portrait.locator('.unreal-athlete'));
  // Measured inside the portrait's border, which is where the figure is placed.
  const circle = await portrait.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { x: box.x + element.clientLeft, y: box.y + element.clientTop, width: element.clientWidth, height: element.clientHeight };
  });
  const figure = await portrait.locator('.unreal-athlete').boundingBox();
  const { left, top, size } = UNREAL_ATHLETE.portrait;
  assert.ok(Math.abs(figure.width / circle.width - UNREAL_ATHLETE.width / size) < 0.08, 'the portrait is scaled to the head-and-collar square');
  assert.ok(Math.abs((circle.x - figure.x) / figure.width - left / UNREAL_ATHLETE.width) < 0.02, 'the portrait is centered on the face');
  assert.ok(Math.abs((circle.y - figure.y) / figure.height - top / UNREAL_ATHLETE.height) < 0.02, 'the portrait starts above the hair');
  checks.push('The round portrait in the top bar is the same athlete, cropped to the head and collar.');

  // Saved on the device, and still there after a reload.
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key) ?? '{}').fighters?.[0]?.look === 'unreal', STORAGE_KEY);
  const first = (await savedState()).fighters[0];
  assert.deepEqual([first.look, first.giTop, first.giPants, first.emblem], ['unreal', NAVY, BLACK, 'none']);
  await nav('Arena');
  const arenaStances = page.getByRole('radiogroup', { name: 'Starting stance' });
  await arenaStances.getByRole('radio', { name: 'Karate Stance', checked: true }).waitFor();
  const arenaCards = await arenaStances.locator('label').all();
  assert.equal(arenaCards.length, portraits.length);
  for (const card of arenaCards) {
    const stance = await card.locator('input').inputValue();
    assert.ok((await stancePortrait(card)).pixels === portraitFor(stance).pixels, `Arena matches the Profile picture for ${stance}`);
  }
  checks.push('All five Arena pictures match the current fighter in Profile.');
  await page.reload();
  await nav('Profile');
  await athleteReady(stageFigure());
  await unrealOnly();
  assert.equal(await swatch('Gi Pants', BLACK).getAttribute('aria-pressed'), 'true');
  assert.equal(await patchField.locator('.image-select-trigger strong').textContent(), 'No Patch');
  await fittedPatch(stageFigure(), 'none');
  assert.ok(near((await painted(stageFigure(), 'after reload')).thigh, black.thigh, 6));
  checks.push('The look and gi colors are saved on the device and return after a reload.');

  for (const name of ['Lion', 'Wave', 'Star', 'Mountain', 'Phoenix']) {
    await patchField.locator('.image-select-trigger').click();
    await patchField.getByRole('option').filter({ hasText: name }).click();
    await fittedPatch(stageFigure(), name.toLowerCase());
  }
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).fighters[0].emblem === 'phoenix', STORAGE_KEY);
  await page.reload();
  await nav('Profile');
  await athleteReady(stageFigure());
  await fittedPatch(stageFigure(), 'phoenix');
  await capture('desktop-unreal-jacket-patch');
  await unrealOnly();
  checks.push('The selected patch stays on the jacket alone after reload.');

  // Count the saved roster including the reserved Gus slot.
  const afterNewSlot = (await savedState()).fighters.length + 1;
  await page.getByRole('button', { name: 'New Slot', exact: true }).click();
  await page.waitForFunction(([key, count]) => JSON.parse(localStorage.getItem(key) ?? '{}').fighters?.length === count, [STORAGE_KEY, afterNewSlot]);
  assert.deepEqual((await savedState()).fighters.map((fighter) => fighter.look), Array(afterNewSlot).fill('unreal'));
  await athleteReady(stageFigure());
  await unrealOnly();

  // The same athlete beside the proficiency test and on the rank path.
  await nav('Training');
  await athleteReady(page.locator('.belt-mini .unreal-athlete.mini-fighter'));
  await rankStudio();
  await capture('desktop-insights');
  checks.push('A new fighter starts as the Unreal athlete and appears in Training and in the studio on the Insights rank path.');
  await desktop.close();

  // ---- A returning visitor ----
  const blueMoves = Object.fromEntries(moves.filter((move) => move.belt === 'blue' && !move.preview).map((move) => [move.id, 5]));
  const threeStripes = Object.fromEntries(promotionPaths.blue.slice(0, Math.ceil(promotionPaths.blue.length * .75)).map(id => [id, 5]));
  const returning = await open({ viewport: { width: 1440, height: 1000 } }, {
    selectedFighterId: 'designed',
    fighters: [
      { id: 'designed', name: 'Designed', look: 'classic', gender: 'girl', hairStyle: 'braided top', skinTone: '#a86b4d', hairColor: '#3b251b', emblem: 'lion', giTop: '#1d7d68', giPants: '#f8fbff', wins: 17, progress: { 'hip-toss': 12 } },
      { id: 'stock-blue', name: 'Stock Blue', giTop: '#f8fbff', giPants: '#f8fbff', progress: blueMoves },
      { id: 'stock-three', name: 'Three Stripes', stance: 'boxer shell', progress: threeStripes },
    ],
  });
  await page.goto(`${base}/?engine=snapshot`);
  await nav('Profile');
  await unrealOnly();
  const migratedFigure = stageFigure().and(page.locator('.is-ready[data-head^="tuya/"]'));
  await migratedFigure.waitFor();
  const migrated = (await savedState()).fighters[0];
  assert.deepEqual([migrated.id, migrated.look, migrated.athleteFace, migrated.athleteHairColor, migrated.athleteSkinTone,
    migrated.giTop, migrated.giPants, migrated.emblem, migrated.wins, migrated.progress['hip-toss']],
    ['designed', 'unreal', 'tuya', 'brown', '#a86b4d', '#1d7d68', '#f8fbff', 'lion', 17, 12]);
  const migratedHead = await migratedFigure.getAttribute('data-head');
  assert.equal(migratedHead, `tuya/${migrated.athleteHair}/brown`);
  await nav('Insights');
  const rankFigure = page.locator('.progress-profile-art .unreal-athlete.is-ready');
  await rankFigure.waitFor();
  assert.equal(await rankFigure.getAttribute('data-head'), migratedHead);
  await page.reload();
  await nav('Profile');
  await unrealOnly();
  await migratedFigure.waitFor();
  assert.equal(await migratedFigure.getAttribute('data-head'), migratedHead);
  const [restored] = (await savedState()).fighters;
  assert.deepEqual([restored.look, restored.giTop, restored.giPants, restored.emblem, restored.wins, restored.progress['hip-toss']],
    ['unreal', '#1d7d68', '#f8fbff', 'lion', 17, 12]);

  await page.getByLabel('Active fighter').selectOption('stock-blue');
  await athleteReady(stageFigure().and(page.locator('[data-head="original/fringe/black/none"]')));
  await unrealOnly();
  assert.match(await page.locator('.profile-stage .profile-art-tags').innerText(), /BLUE BELT/i);
  const blue = await painted(stageFigure(), 'white gi, blue belt');
  assert.equal(beltColors.blue, '#2368ff');
  assert.ok(blue.belt[2] >= 150 && blue.belt[2] - blue.belt[0] >= 80, `the belt follows the rank (${blue.belt})`);
  assert.ok(bright(blue.chest, 180) && bright(blue.thigh, 150), 'the belt color leaves the gi alone');
  await capture('returning-blue-belt');
  await stanceRanks('blue', 0, 1);
  await page.getByLabel('Active fighter').selectOption('stock-three');
  await stanceField().locator('.image-select-trigger').click();
  await stanceRanks('white', 3, unrealStancePictures.length + 1);
  checks.push('The chosen stance and all five options follow the active fighter’s belt and earned stripes.');
  checks.push('The migrated fighter keeps her colors, patch, wins and reps after reload. A stock fighter wears the earned belt.');
  await returning.close();

  // ---- Phones ----
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true }, stockRoster);
    await page.goto(`${base}/?engine=snapshot`);
    await nav('Profile');
    await athleteReady(stageFigure());
    assert.equal(await fits(), true, `${viewport.width}-pixel Profile must not scroll sideways`);
    const layout = await insideStage();
    assert.ok(layout.figure.height >= 380, 'an upright phone shows a tall athlete');
    await unrealOnly();
    const copy = page.locator('.gi-colors-athlete');
    await checkStancePlacement(false);
    await copy.scrollIntoViewIfNeeded();
    await athleteReady(copy);
    await fittedPatch(copy, 'triangle');
    const copyBox = await copy.boundingBox();
    assert.ok(copyBox.height >= 120, 'a copy of the athlete sits beside the gi swatches');
    await swatch('Gi Jacket', NAVY).tap();
    const beside = await painted(copy, `${viewport.width}px copy beside the swatches`);
    assert.ok(beside.chest[2] - beside.chest[0] >= 30, 'the copy beside the swatches repaints as a color is tapped');
    const swatchBox = await swatch('Gi Jacket', NAVY).boundingBox();
    assert.ok(swatchBox.y < copyBox.y + copyBox.height && swatchBox.y + swatchBox.height > copyBox.y, 'the swatches and the copy are on screen together');
    assert.equal(await fits(), true);
    layouts.push({ viewport, ...layout, copy: copyBox });
    await capture(`phone-${viewport.width}`);
    await nav('Training');
    await athleteReady(page.locator('.belt-mini .unreal-athlete.mini-fighter'));
    assert.equal(await fits(), true, `${viewport.width}-pixel Training must not scroll sideways`);
    await rankStudio();
    await phone.close();
  }
  checks.push('At 390 and 320 pixels the athlete is tall, nothing scrolls sideways, and a copy beside the gi swatches repaints as colors are tapped.');

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every athlete asset must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, layouts, samples, images: images.length, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true, timeout: 10000 }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, layouts, samples, images, pageErrors: errors, consoleErrors, runnerErrors: runner.errors, failedResponses });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
}
