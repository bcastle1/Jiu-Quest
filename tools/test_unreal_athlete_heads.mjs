// Verifies the head choices of the Unreal athlete in the built site in a real
// browser: the Fighter Creator offers the faces, hairstyles, hair colours and
// beards; each choice paints its own Unreal picture over the athlete; gi colors
// still repaint only the gi; the choices are saved, and they show on the
// player's athlete in the top bar, the Overview, Training position stills
// and the Academy scoreboard portrait and stance animation; the classic
// position picture follows the chosen hair; a picture that cannot load never
// leaves a head painted in part, and is tried again. The browser draws these
// scenes without running Unreal or a stream.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import { chooseFighter, checkActiveStance } from './active_fighter.mjs';
import { chooseOpponent, selectedOpponentId } from './arena_opponent.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { createServer as createViteServer } from 'vite';
import { beltColors } from '../src/data/curriculum.js';
import { defaultNpcs } from '../src/storage.js';
import { UNREAL_ATHLETE } from '../src/unreal/athlete.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { ATHLETE_FACES, PRESET_FACES, ATHLETE_HAIRS, ATHLETE_HAIR_COLORS, athleteFace, athleteHeadKey } from '../src/unreal/athleteHeadOptions.js';
import { FACIAL_HAIR_STYLES } from '../src/unreal/facialHair.js';
import { ATHLETE_HEADS, athleteBaseUrl, athleteHairThumb, athleteHeadThumb, athleteHeadPicture, athleteHeadUrl, athleteJacketUrl, standingBaseUrl, standingHeadPictures, standingHeadUrl, standingJacketUrl } from '../src/unreal/athleteHeads.js';
import { findUnrealPositionStill } from '../src/unreal/positionStills.js';
import { runnerNetwork } from './runner_network.mjs';
import { canvasFrame, selectStandingStill, stanceStage, waitForMovingStance } from './standing_animation_browser.mjs';
import { verifyStandingAppearance } from './verify_standing_appearance.mjs';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'unreal-athlete-heads');
await mkdir(artifacts, { recursive: true });
const checks = [], images = [], errors = [], consoleErrors = [], expectedConsoleErrors = [], failedResponses = [], layouts = [], samples = [];
const runner = runnerNetwork('unreal-athlete-heads');
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader'], ...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.wav': 'audio/wav' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'Portraits, position stills and stance animations in desktop Chromium, with phone viewport emulation. No Unreal runtime, stream or physical device.' };
const STORAGE_KEY = 'jiuquest:v1';
const NAVY = '#112a58', BLACK = '#151922';
const STILL = findUnrealPositionStill('standing');
const { athlete: FRONT, standing: STANDING } = ATHLETE_HEADS;
const PUBLISHED_KEY = 'original/fringe/black/none';
const femaleOnly = new Set(['curly-bob', 'layered-bob', 'messy-bob', 'straight-bangs', 'braided-updo']);
const sharedHair = ATHLETE_HAIRS.filter(({ id }) => !femaleOnly.has(id));
// Walter's original portrait has a layered bob. His default must use the fitted fringe instead.
const defaultPresetKey = (face) => face.id === 'walter' ? 'walter/fringe/black' : face.id;
const feminineFront = '/assets/unreal-athlete/feminine';
const feminineStanding = '/assets/unreal-positions/standing/feminine';
// Places on the front-view figure, as fractions of its width and height.
// Both jacket cuts share these sample points in the 900 × 1760 Profile camera.
const frontPoint = (x, y) => [x / FRONT.width, y / FRONT.height];
const POINTS = {
  crown: [0.472, 0.03], cheek: [0.44, 0.085], face: [0.515, 0.07], chest: [0.48, 0.25], belt: [0.58, 0.43], thigh: [0.33, 0.63],
  hand: frontPoint(624, 762), farHand: frontPoint(243, 758),
  elbow: frontPoint(744, 560), farElbow: frontPoint(152, 560),
  insideArm: frontPoint(635, 610), insideFarArm: frontPoint(254, 610),
  oldHand: frontPoint(710, 932), oldFarHand: frontPoint(202, 932),
};
const headFile = athleteHeadUrl;
const fields = (face, hair, hairColor, beard) => ({ athleteFace: face, athleteHair: hair, athleteHairColor: hairColor, athleteBeard: beard });
const nativeRoster = defaultNpcs.map(npc => ({...npc, look:'unreal'}));
const savedFighter = (head, extra = {}) => ({ selectedFighterId: 'fighter-heads', fighters: [{ id: 'fighter-heads', name: 'Head Tester', country: 'Brazil', look: 'unreal', giTop: '#f8fbff', giPants: '#f8fbff', stance: 'wrestling stance', aura: 'void violet', startPose: 'standing', ...head, ...extra }], npcs:nativeRoster });
let browser, server, page, blocked = null;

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
const isBlockedAsset = (url) => url.pathname === blocked;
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
  // One profile below removes a head file on purpose; its load error is expected.
  if (blocked) await page.route(isBlockedAsset, (route) => route.abort());
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() !== 'error') return; const entry = { text: message.text(), location: message.location() }; if (!runner.take(entry)) (blocked ? expectedConsoleErrors : consoleErrors).push(entry); });
  page.on('response', (response) => { if (response.status() >= 400) failedResponses.push({ url: response.url(), status: response.status() }); });
  return context;
}

const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const nav = async (name) => { await page.getByRole('button', { name, exact: true }).click(); };
const technique = async (name) => { await page.getByRole('button', { name: new RegExp(name) }).first().click(); };
const stageFigure = () => page.locator('.profile-stage .unreal-athlete-stage-figure');
const group = (name) => page.locator('.athlete-head-picker').getByRole('group', { name, exact: true });
const choice = (name, label) => group(name).getByRole('button', { name: label, exact: true });
const faceName = (id) => `Face ${ATHLETE_FACES.findIndex(face => face.id === id) + 1}`;
const faceChoice = (id) => choice('Face', faceName(id));
const pictureSummaries = () => ['face', 'hair'].map(part =>
  page.locator(`.athlete-head-section[data-part="${part}"] > summary`));
async function checkSummaryPortrait(summary, portrait) {
  await portrait.waitFor();
  const thumbnail = await portrait.boundingBox();
  const header = await summary.boundingBox();
  assert.ok(thumbnail.width === 34 && thumbnail.height === 34 &&
    thumbnail.x >= header.x && thumbnail.x + thumbnail.width <= header.x + header.width &&
    thumbnail.y >= header.y && thumbnail.y + thumbnail.height <= header.y + header.height,
    `the 34px portrait fits inside ${await summary.innerText()}`);
}
const beardSection = () => page.locator('.athlete-head-section[data-part="beard"]');
async function expandFacialHair() {
  if (await beardSection().getAttribute('open') === null) await beardSection().locator('summary').click();
}
async function openProfileChoices() {
  await nav('Profile');
  const sections = page.locator('.athlete-head-section');
  await sections.first().waitFor();
  assert.deepEqual(await page.locator('.builder-panel .athlete-form .field > span').allTextContents(), ['Name', 'Country']);
  assert.equal(await page.locator('.fighter-look-note').count(), 0);
  const parts = await sections.evaluateAll(items => items.map(item => item.dataset.part));
  assert.deepEqual(parts.filter(part => part !== 'beard'), ['face', 'hair']);
  assert.equal(await page.locator('.athlete-head-section[open]').count(), 0,
    'Face, Hair and Facial hair start collapsed on each visit to Profile');
  for (const part of parts) {
    await page.locator(`.athlete-head-section[data-part="${part}"] > summary`).click();
  }
}
const hairOptions = () => group('Hair').getByRole('button').evaluateAll(buttons => buttons.map(button => button.dataset.option));
const sourceNames = new RegExp(`\\b(?:${ATHLETE_FACES.map(face => face.label).join('|')})\\b`, 'i');
const colorChoice = (label) => group('Hair color').getByRole('button', { name: `Hair color: ${label}`, exact: true });
const swatch = (label, color) => page.getByRole('button', { name: `${label}: ${color}`, exact: true });
const savedState = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const pressed = async (name) => group(name).locator('button[aria-pressed="true"]').evaluateAll((buttons) => buttons.map((button) => button.dataset.option));
async function checkColorRows() {
  const rows = await page.locator('.builder-panel .swatch-row').evaluateAll(groups => groups.map(group => {
    const label = group.querySelector('span').getBoundingClientRect();
    const dots = [...group.querySelectorAll(':scope > div > button')].map(button => button.getBoundingClientRect());
    return {
      label: group.getAttribute('aria-label'),
      start: dots[0].left,
      aligned: dots.every(dot => Math.abs(dot.top + dot.height / 2 - label.top - label.height / 2) < 1),
    };
  }));
  assert.deepEqual(rows.map(row => row.label), ['Hair color', 'Skin Tone', 'Gi Jacket', 'Gi Pants']);
  assert.ok(rows[0].aligned, 'all four hair colors sit beside the Hair Color label');
  assert.ok(rows.every(row => Math.abs(row.start - rows[0].start) < 1), 'hair, skin and gi colors start in the same column');
}
async function facialHairPreview() {
  await expandFacialHair();
  const preview = beardSection().locator('.athlete-head-preview');
  await preview.waitFor();
  const placement = await preview.evaluate(element => {
    const box = element.getBoundingClientRect();
    const section = element.closest('details').querySelector('.athlete-beards').getBoundingClientRect();
    return { right: section.right - box.right, bottom: section.bottom - box.bottom, width: box.width, height: box.height };
  });
  assert.ok(placement.width >= 70 && Math.abs(placement.width - placement.height) < 1 &&
    [placement.right, placement.bottom].every(gap => gap >= -1 && gap <= 2),
    `the square face preview sits at the bottom right of Facial hair (${JSON.stringify(placement)})`);
  return preview;
}
const near = (a, b, tolerance) => a.every((value, index) => Math.abs(value - b[index]) <= tolerance);
const rgb = (hex) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;

async function capture(name, { element, ...options } = {}) {
  const file = resolve(artifacts, `${name}.png`);
  const data = element ? await element.screenshot({ path: file }) : await page.screenshot({ path: file, fullPage: true, ...options });
  images.push({ name, path: file, bytes: data.length });
}

// The athlete shows the head named by `key`: the right base, and the right picture over it in the right place.
async function athleteShows(figure, key) {
  await figure.and(page.locator(`.is-ready[data-head="${key}"]`)).waitFor({ timeout: 30000 });
  const [face, hair, hairColor, beard] = key.split('/');
  const styledPreset = Boolean(athleteFace(face).portrait && hair);
  const isBase = key === athleteHeadKey({ face, ...athleteFace(face).base });
  const state = await figure.evaluate(async (element) => {
    const base = element.querySelector(':scope > img:first-child');
    const head = element.querySelector(':scope > img.unreal-athlete-head');
    const groom = element.querySelector(':scope > img.unreal-athlete-hair');
    await Promise.all([base, head, groom].filter(Boolean).map((image) => image.decode()));
    // The gi layers are backgrounds: wait until each of their files can be painted too, then for a frame.
    const layers = [...element.querySelectorAll('.unreal-athlete-layer')];
    const layerFiles = layers.map(layer => getComputedStyle(layer).backgroundImage.match(/^url\("([^"]+)"\)/)[1]);
    await Promise.all(layerFiles.map((url) => { const image = new Image(); image.src = url; return image.decode(); }));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    // The head is placed against the base picture, which fills the figure inside its border (some figures have
    // one). Sizes read from the figure itself are whole pixels, too coarse for a figure 27 pixels wide.
    const box = base.getBoundingClientRect();
    const place = (image) => { const r = image.getBoundingClientRect(); return [(r.x - box.x) / box.width, (r.y - box.y) / box.height, r.width / box.width, r.height / box.height]; };
    return {
      base: [new URL(base.currentSrc).pathname, base.naturalWidth, base.naturalHeight],
      bodyVersions: [base.currentSrc, ...layerFiles].map(url => new URL(url).searchParams.get('v')),
      handsOnHips: element.matches('.hero-athlete .unreal-athlete, .position-lab-portrait .unreal-athlete, .progress-profile-art .unreal-athlete, .profile-stage .unreal-athlete-stage-figure, .gi-colors-athlete'),
      arms: Boolean(element.querySelector(':scope > canvas[data-layer="arms"]')),
      groom: groom ? new URL(groom.currentSrc).pathname : null,
      head: head ? { src: new URL(head.currentSrc).pathname, natural: [head.naturalWidth, head.naturalHeight], place: place(head), opacity: getComputedStyle(head).opacity, blend: getComputedStyle(head).mixBlendMode } : null,
      // the head lies over the base and under every gi layer
      order: [...element.children].map((child) => child === base ? 'base' : child === head ? 'head' : child === groom ? 'hair' :
        child.dataset.garment ? 'patch-' + child.dataset.garment : child.dataset.layer),
      patches: [...element.querySelectorAll('.athlete-gi-patch')].map(place),
      layers: Object.fromEntries(layers.map((layer, i) => [layer.dataset.layer, new URL(layerFiles[i]).pathname])),
    };
  });
  const feminine = hasFeminineBody(face);
  assert.equal(state.arms, state.handsOnHips, 'Overview, Lab, Insights, Profile and its gi preview share the hands-on-hips pose');
  const details = state.patches.length ? ['patch-jacket'] : [];
  if (state.handsOnHips) details.unshift('arms');
  if (state.patches.length) {
    assert.equal(state.patches.length, 1, 'The jacket carries the only patch');
    const [x, y, w, h] = state.patches[0];
    const [cx, cy] = feminine ? [.595, .232] : [.61, .24];
    assert.ok(Math.abs(x + w / 2 - cx) < .003 && Math.abs(y + h / 2 - cy) < .003,
      'The patch follows the displayed jacket cut');
  }
  if (feminine) {
    assert.match(state.bodyVersions[0], /^[a-f0-9]{16}$/);
    assert.equal(new Set(state.bodyVersions).size, 1, 'the fitted body and gi use the same release');
  }
  const styledFolder = feminine ? `${feminineFront}/${face}/styled-` : `/assets/unreal-athlete/hair-bases/${face}/`;
  const base = styledPreset ? `${styledFolder}base.webp` : athleteBaseUrl(face);
  const jacket = styledPreset ? `${styledFolder}jacket.webp` : athleteJacketUrl(face);
  const pants = feminine ? `${feminineFront}/pants.webp` : UNREAL_ATHLETE.layers.pants;
  const belt = feminine ? `${feminineFront}/belt.webp` : UNREAL_ATHLETE.layers.belt;
  assert.deepEqual(state.base, [base, FRONT.width, FRONT.height], `${key}: base picture`);
  assert.deepEqual(state.layers, { jacket, pants, belt }, `${key}: gi layers`);
  if (styledPreset) {
    const expectedHair = athleteHeadPicture({ ...fields(face, hair, hairColor, beard), athleteHairStyled: true }).hair;
    assert.equal(state.groom, expectedHair?.url ?? null);
    assert.equal(state.head, null);
    assert.deepEqual(state.order, ['base', 'jacket', 'pants', 'belt', ...details, ...(expectedHair ? ['hair'] : [])]);
  } else if (isBase) {
    assert.equal(state.head, null, `${key} is what its base shows: nothing is laid over it`);
    assert.deepEqual(state.order, ['base', 'jacket', 'pants', 'belt', ...details]);
  } else {
    const [left, top, width, height] = FRONT.headBox;
    assert.deepEqual([state.head.src, state.head.natural], [headFile(key), [width, height]], `${key}: head picture`);
    const want = [left / FRONT.width, top / FRONT.height, width / FRONT.width, height / FRONT.height];
    assert.ok(state.head.place.every((value, index) => Math.abs(value - want[index]) < 0.004), `${key}: the head lies on the head (${state.head.place.map((value) => value.toFixed(4))} against ${want.map((value) => value.toFixed(4))})`);
    assert.deepEqual([state.head.opacity, state.head.blend], ['1', 'normal']);
    assert.deepEqual(state.order, ['base', 'head', 'jacket', 'pants', 'belt', ...details]);
  }
  return { face, hair, hairColor, beard };
}

// Average color of a small patch at each named place, read from what the browser painted.
async function painted(figure, label) {
  const data = (await figure.screenshot()).toString('base64');
  const colors = await page.evaluate(async ({ data, points }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return Object.fromEntries(Object.entries(points).map(([name, [x, y]]) => {
      const pixels = context.getImageData(Math.round(x * canvas.width) - 3, Math.round(y * canvas.height) - 3, 7, 7).data;
      const sum = [0, 0, 0];
      for (let index = 0; index < pixels.length; index += 4) for (let channel = 0; channel < 3; channel += 1) sum[channel] += pixels[index + channel];
      return [name, sum.map((value) => Math.round(value / (pixels.length / 4)))];
    }));
  }, { data, points: POINTS });
  samples.push({ label, colors });
  return colors;
}

function checkProfilePose(white, navy, face) {
  for (const point of ['hand', 'farHand']) {
    const [r, g, b] = white[point];
    assert.ok(r > g + 5 && r > b + 10, `${face} shows skin at the hip (${point} ${white[point]})`);
    assert.ok(near(white[point], navy[point], 5), `${face} keeps the ${point} clear of the gi tint`);
  }
  for (const point of ['elbow', 'farElbow']) {
    const [r, , b] = navy[point];
    assert.ok(white[point][0] - r > 50 && b - r > 15, `${face} bends the sleeve outward at the ${point} (${white[point]} to ${navy[point]})`);
  }
  // The studio background must show inside each bent elbow and beside both thighs.
  for (const point of ['insideArm', 'insideFarArm', 'oldHand', 'oldFarHand']) {
    assert.ok(Math.max(...white[point]) < 25, `${face} shows clear space at ${point} (${white[point]})`);
  }
}

// The standing still shows the player's head in the player's place: on the
// athlete that wears the player's pants color (`playerPants`, which the rival
// does not wear).
async function stillShows(scope, key, playerPants, playerJacket) {
  if (scope === 'main') await selectStandingStill(page);
  assert.equal(await page.locator('.standing-idle-filter').count(),0,'the native still holds the selected pose');
  await page.waitForFunction((selector) => {
    const element = document.querySelector(selector);
    return element?.dataset.ready === 'ready' && element.dataset.picture === 'unreal';
  }, `${scope} .grappling-snapshot-stage`, { timeout: 30000 });
  const [face] = key.split('/');
  const isBase = key === athleteHeadKey({ face, ...athleteFace(face).base });
  const state = await page.locator(`${scope} .unreal-position-still`).evaluate(async (element) => {
    const base = element.querySelector(':scope > img:not(.unreal-position-head)');
    const heads = [...element.querySelectorAll(':scope > img.unreal-position-head')];
    await Promise.all([base, ...heads].map((image) => image.decode()));
    const box = element.getBoundingClientRect();
    return {
      base: [new URL(base.currentSrc).pathname, base.naturalWidth, base.naturalHeight],
      heads: heads.map((head) => { const r = head.getBoundingClientRect(); return { role: head.dataset.head, src: new URL(head.currentSrc).pathname, natural: [head.naturalWidth, head.naturalHeight], place: [(r.x - box.x) / box.width, (r.y - box.y) / box.height, r.width / box.width, r.height / box.height] }; }),
      order: [...element.children].map((child) => (child.tagName === 'IMG' ? (child.classList.contains('unreal-position-head') ? 'head' : 'base') : 'layer')),
      layers: Object.fromEntries([...element.querySelectorAll('.unreal-position-layer')].map((layer) => [layer.dataset.layer, new URL(getComputedStyle(layer).backgroundImage.replace(/^url\(["']?|["']?\)$/g, '')).pathname])),
      colors: Object.fromEntries([...element.querySelectorAll('.unreal-position-layer')].map((layer) => [layer.dataset.layer, getComputedStyle(layer).backgroundColor])),
    };
  });
  // The player's place is where a head is laid, or, for a face with a base of its own, which base is shown.
  const roles = ['lead', 'other'];
  const baseOf = (role) => {
    if (face === 'walter') return `/assets/unreal-positions/standing/hair-bases/walter/${role}-base.webp`;
    if (hasFeminineBody(face)) return `${feminineStanding}/presets/${face}/${role}-base.webp`;
    return standingBaseUrl(STILL, role, face);
  };
  const role = isBase ? roles.find((candidate) => state.base[0] === baseOf(candidate)) : state.heads[0]?.role;
  assert.ok(roles.includes(role), `${key}: the player's athlete was found in the still (${JSON.stringify(state)})`);
  // The chosen head is on the player's athlete, not on the rival's.
  const wearsPlayerPants = roles.filter((candidate) => state.colors[`${candidate}Pants`] === rgb(playerPants));
  assert.deepEqual(wearsPlayerPants, [role], `${key}: the head is on the athlete in the player's gi (${JSON.stringify(state.colors)})`);
  if (playerJacket) {
    assert.equal(state.colors[`${role}Jacket`], rgb(playerJacket));
    assert.notEqual(state.colors[`${role}Jacket`], state.colors[`${role}Pants`]);
    assert.ok(state.colors[`${role}Belt`]);
  }
  assert.deepEqual(state.base, [baseOf(role), STANDING.width, STANDING.height], `${key}: base of the still`);
  // Each athlete keeps the clothes that fit their own silhouette.
  const jacketLayer = role === 'lead' ? 'leadJacket' : 'otherJacket';
  const wantLayers = Object.fromEntries(Object.entries(STILL.layers).filter(([name]) => name !== 'base').map(([name, url]) => [name, name === jacketLayer ? standingJacketUrl(STILL, role, face) : url]));
  if (face === 'walter') {
    wantLayers[jacketLayer] = `/assets/unreal-positions/standing/hair-bases/walter/${role}-jacket.webp`;
    await page.locator(`${scope} .unreal-position-hair[data-hair="${role}"][src*="fringe-black.webp"]`).evaluate(image => image.decode());
  }
  if (hasFeminineBody(face)) {
    wantLayers[jacketLayer] = `${feminineStanding}/presets/${face}/${role}-jacket.webp`;
    wantLayers[`${role}Pants`] = `${feminineStanding}/${role}-pants.webp`;
    wantLayers[`${role}Belt`] = `${feminineStanding}/${role}-belt.webp`;
  }
  assert.deepEqual(state.layers, wantLayers, `${key}: gi layers of the still`);
  if (isBase) assert.deepEqual(state.heads, []);
  else {
    assert.equal(state.heads.length, 1, 'only the player has a chosen head');
    const [left, top, width, height] = STANDING[role].headBox;
    assert.deepEqual([state.heads[0].src, state.heads[0].natural], [standingHeadUrl(role, key), [width, height]]);
    const want = [left / STANDING.width, top / STANDING.height, width / STANDING.width, height / STANDING.height];
    assert.ok(state.heads[0].place.every((value, index) => Math.abs(value - want[index]) < 0.004), `${key}: the head lies on the ${role} athlete's head`);
    assert.deepEqual(state.order.slice(0, 3), ['base', 'head', 'layer'], 'the head lies under the gi layers');
  }
  return role;
}

async function checkStandingHair(scope, role, fighter, partner) {
  if (scope === 'main') await selectStandingStill(page);
  const opposite = role === 'lead' ? 'other' : 'lead';
  const expected = standingHeadPictures(STILL, { [role]: fighter, [opposite]: partner });
  const figure = page.locator(`${scope} .unreal-position-still.is-ready`);
  await figure.locator(`:scope > img[src^="${expected.base}?v="]`).evaluate((image) => image.decode());
  if (expected.otherBase) {
    await figure.locator(`img.unreal-position-other-base[src^="${expected.otherBase}?v="]`).evaluate((image) => image.decode());
  }
  for (const [place, athlete] of [[role, fighter], [opposite, partner]]) {
    if (!hasFeminineBody(athlete?.athleteFace)) continue;
    const prefix = `${feminineStanding}/hair-bases/${athlete.athleteFace}/${place}`;
    await figure.locator(`:scope > img[src^="${prefix}-base.webp?v="]`).evaluate((image) => image.decode());
    for (const [layer, url] of [['Jacket', `${prefix}-jacket.webp`], ['Pants', `${feminineStanding}/${place}-pants.webp`], ['Belt', `${feminineStanding}/${place}-belt.webp`]]) {
      const background = await figure.locator(`[data-layer="${place}${layer}"]`).evaluate((part) => part.style.backgroundImage);
      assert.ok(background.includes(`${url}?v=`), `${athlete.athleteFace} wears its fitted ${layer} in the ${place} role`);
    }
  }
  const versions = await figure.evaluate((element) => Array.from(element.children, (part) => {
    const url = part.tagName === 'IMG' ? part.src : getComputedStyle(part).backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
    return new URL(url).searchParams.get('v');
  }));
  assert.equal(new Set(versions).size, 1, 'all standing images and wardrobe layers load from the same release');
  assert.match(versions[0], /^[a-f0-9]{16}$/);
  const dismiss = page.getByRole('button', { name: 'Dismiss notification', exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
  await figure.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
  for (const sprite of expected.hairs) {
    const groom = figure.locator(`.unreal-position-hair[data-hair="${sprite.role}"][src^="${sprite.url}?v="]`);
    await groom.evaluate((image) => image.decode());
    const visible = await figure.screenshot();
    const withoutGroom = await figure.screenshot({ style: `.unreal-position-hair[data-hair="${sprite.role}"] { visibility: hidden !important; }` });
    assert.ok(!visible.equals(withoutGroom), `the ${sprite.role} hairstyle visibly paints over the standing figure`);
  }
  assert.equal(await figure.locator(`.unreal-position-hair[data-hair="${role}"]`).count(), fighter.athleteHair === 'shaved' ? 0 : 1);
  assert.equal(await figure.locator(`.unreal-position-hair[data-hair="${opposite}"]`).count(), partner ? 1 : 0);
}

// Exercise the real protected editor in a loopback-only component fixture.
// Its saved roster is then opened in the public application under test.
async function styleRival(roster) {
  const fixture = await createViteServer({
    // The rival form only needs the UI dependencies. Skip the release asset plugins and app-wide scan.
    configFile: false, esbuild: { jsx: 'automatic' },
    cacheDir: 'tmp/standing-editor-vite', logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    plugins: [{
      name: 'standing-rival-editor-test', enforce: 'pre',
      transform(source, id) {
        if (id.replaceAll('\\', '/').endsWith('/src/App.jsx?standing-editor-test')) return `${source}\nexport { AdminPanel };`;
      },
    }],
  });
  const context = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, roster);
  try {
    await fixture.listen();
    // Cold Vite startup can exceed 30 seconds on the local editor fixture.
    await page.goto(`http://127.0.0.1:${fixture.httpServer.address().port}/tools/__tests__/standing-rival.html`, { timeout: 120000 });
    const editor = page.locator('.npc-editor').first();
    await editor.locator('.athlete-head-picker').waitFor({ timeout: 120000 });
    assert.equal(await editor.getByRole('combobox', { name: /^(Fighter look|Hair Style|Gender|Facial hair)$/i }).count(), 0);
    assert.equal(await editor.locator('option[value="classic"], .fighter-look-picker').count(), 0);
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.npcs[0].look === 'unreal', STORAGE_KEY);
    assert.equal((await savedState()).npcs[0].id, 'standing-rival', 'the saved rival opens directly in the Unreal editor');
    const patch = editor.getByRole('combobox', { name: 'Patch', exact: true });
    await patch.selectOption('phoenix');
    const pick = (group, name) => editor.getByRole('group', { name: group, exact: true }).getByRole('button', { name, exact: true });
    await pick('Face', faceName('isaiah')).click();
    await pick('Skin Tone', 'Skin Tone: Deep').click();
    await pick('Facial hair', 'Goatee').click();
    const styledRival = (await savedState()).npcs[0];
    assert.deepEqual([styledRival.athleteSkinTone, styledRival.athleteFacialHair], ['#6f432f', 'goatee']);
    await pick('Face', faceName('vivian')).click();
    assert.equal(await editor.getByRole('group', { name: 'Facial hair', exact: true }).count(), 0);
    await pick('Face', faceName('isaiah')).click();
    await pick('Skin Tone', 'Original skin tone').click();
    await pick('Facial hair', 'Original').click();
    await pick('Hair', 'Twisted braids').click();
    await pick('Hair color', 'Hair color: Blond').click();
    await editor.getByRole('combobox', { name: 'Belt', exact: true }).selectOption('blue');
    const preview = editor.locator('.npc-preview-card .unreal-athlete.is-ready[data-head="isaiah/twisted-braids/blond"]');
    await preview.locator('.unreal-athlete-hair').evaluate((image) => image.decode());
    await page.reload();
    await preview.locator('.unreal-athlete-hair').evaluate((image) => image.decode());
    assert.equal(await patch.inputValue(), 'phoenix');
    assert.equal(await pick('Hair', 'Twisted braids').getAttribute('aria-pressed'), 'true');
    assert.ok(await fits(), 'the NPC appearance editor fits the phone viewport');
    const result = await savedState();
    const [rival] = result.npcs;
    assert.deepEqual([rival.look, rival.athleteFace, rival.athleteHair, rival.athleteHairColor, rival.belt, rival.emblem], ['unreal', 'isaiah', 'twisted-braids', 'blond', 'blue', 'phoenix']);
    return result;
  } finally {
    await context.close();
    await fixture.close();
  }
}

try {
  const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  // ---- A stock fighter in the Fighter Creator ----
  const stockRoster = { ...savedFighter({}), gusStarterApplied: true };
  const desktop = await open({ viewport: { width: 1440, height: 1000 } }, stockRoster);
  await page.goto(`${base}/?engine=snapshot&stancePlayer=legacy`);
  await openProfileChoices();
  await page.getByRole('heading', { level: 1, name: 'Fighter Creator', exact: true }).waitFor();
  await athleteShows(stageFigure(), PUBLISHED_KEY);
  await checkColorRows();
  const faces = group('Face').getByRole('button');
  assert.deepEqual(await faces.allTextContents(), ATHLETE_FACES.map(() => ''), 'face cards have no captions');
  assert.deepEqual(await faces.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
    ATHLETE_FACES.map((_, index) => `Face ${index + 1}`));
  assert.equal(ATHLETE_HAIRS.length, 18);
  assert.equal(sharedHair.length, 13);
  assert.deepEqual(await group('Hair').getByRole('button').allInnerTexts(), sharedHair.map(hair => hair.label),
    'each hairstyle has only its generic style name');
  const pickerDescriptions = await page.locator('.athlete-head-picker [aria-description], .athlete-head-picker [title], .athlete-head-picker img[alt]')
    .evaluateAll(elements => elements.map(el => [el.getAttribute('aria-description'), el.title, el.getAttribute('alt')].join(' ')).join(' '));
  assert.doesNotMatch(pickerDescriptions, sourceNames);
  await athleteShows((await facialHairPreview()).locator('.unreal-athlete'), PUBLISHED_KEY);
  assert.deepEqual(await group('Face').getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.dataset.option)), ATHLETE_FACES.map((option) => option.id));
  assert.deepEqual(await hairOptions(), sharedHair.map(hair => hair.id));
  assert.deepEqual(await group('Hair color').getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.dataset.option)), ATHLETE_HAIR_COLORS.map((option) => option.id));
  assert.deepEqual(await group('Facial hair').getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.dataset.option)), FACIAL_HAIR_STYLES.map((option) => option.id));
  assert.deepEqual([await pressed('Face'), await pressed('Hair'), await pressed('Hair color'), await pressed('Facial hair')], [['original'], ['fringe'], ['black'], ['none']]);
  // Force lazy images to load even when the long list extends below the viewport.
  await page.locator('.athlete-head-options img').evaluateAll((images) => images.forEach((image) => { image.loading = 'eager'; }));
  await page.waitForFunction(() => [...document.querySelectorAll('.athlete-head-options img')].every((image) => image.complete && image.naturalWidth > 0));
  const thumbs = await page.locator('.athlete-head-options img').evaluateAll((pictures) => pictures.map((picture) => [new URL(picture.currentSrc || picture.src).pathname, picture.naturalWidth, picture.naturalHeight]));
  const faceSources = ATHLETE_FACES.map(face => face.base || face.id === 'omari' ? athleteBaseUrl(face.id) : athleteHeadThumb(face.id));
  assert.deepEqual(thumbs.map(([url]) => url), [...faceSources, ...sharedHair.map((hair) => athleteHairThumb('original', hair.id))]);
  assert.ok(thumbs.slice(ATHLETE_FACES.length).every(([, width, height]) => width === height && width >= 128));
  const crops = await group('Face').locator('img').evaluateAll(images => images.map(image => {
    const rect = image.getBoundingClientRect(), parent = image.parentElement.getBoundingClientRect();
    return image.naturalHeight === image.naturalWidth
      ? image.naturalWidth === 144
      : Math.abs(rect.top - parent.top) < 1 && Math.abs(rect.width - 3 * parent.width) < 1;
  }));
  assert.ok(crops.every(Boolean), 'the face choices include both the crown and the chin');
  assert.equal(athleteHeadThumb('walter'), athleteHairThumb('walter', 'fringe'));
  assert.equal(athleteHeadThumb('aoi'), athleteHairThumb('aoi', 'updo-buns'));
  for (const face of PRESET_FACES) {
    await faceChoice(face.id).click();
    const picture = athleteHeadPicture({ athleteFace: face.id });
    const shown = picture.base ?? face.portrait;
    await stageFigure().locator(`img[src^="${shown}"]`).evaluate((image) => image.decode());
    assert.equal(await beardSection().count(), hasFeminineBody(face.id) ? 0 : 1);
    assert.deepEqual(await pressed('Face'), [face.id]);
    const options = hasFeminineBody(face.id) ? ATHLETE_HAIRS : sharedHair;
    assert.deepEqual(await hairOptions(), options.map(hair => hair.id), face.id);
    assert.deepEqual(await pressed('Hair'), [face.id === 'walter' ? 'fringe' : face.nativeHair]);
    if (face.id === 'walter') assert.equal(await page.getByRole('button', { name: 'Restore original hairstyle' }).count(), 0);
    if (face.front) {
      await athleteShows(stageFigure(), defaultPresetKey(face));
      const layers = await stageFigure().locator('.unreal-athlete-layer').evaluateAll((elements) =>
        elements.map((layer) => [layer.dataset.layer, layer.style.backgroundImage]));
      assert.deepEqual(layers.map(([name]) => name), ['jacket', 'pants', 'belt']);
      assert.ok(layers[0][1].includes(picture.jacket));
    }
  }
  // Aoi has an authored beard. Every choice, including clean-shaven, must
  // change the rendered jaw on his own face and survive a saved-profile reload.
  await faceChoice('aoi').click();
  await swatch('Skin Tone', 'Deep').click();
  const beardPreview = await facialHairPreview();
  const summaries = pictureSummaries();
  for (const summary of summaries) await summary.click();
  const portraits = summaries.map(summary => summary.locator('.head-choice-preview'));
  const composite = (figure = stageFigure()) => figure.locator('canvas.athlete-front-appearance[data-ready="true"]');
  const facePixels = figure => composite(figure).evaluate(async canvas => {
    const cheekAndJaw = canvas.getContext('2d').getImageData(365, 120, 136, 166);
    return new Uint8Array(await crypto.subtle.digest('SHA-256', cheekAndJaw.data)).join(',');
  });
  await composite().waitFor();
  for (const preview of [...portraits, beardPreview]) {
    const top = await preview.evaluate(el => el.querySelector('.unreal-athlete').getBoundingClientRect().top
      - el.getBoundingClientRect().top);
    assert.ok(top >= 0, 'the tall groom is fully inside the Face, Hair and Facial hair previews');
  }
  const deep = await painted(stageFigure(), 'Selected skin and original beard');
  const jaws = new Set();
  for (const style of FACIAL_HAIR_STYLES) {
    await choice('Facial hair', style.label).click();
    const jaw = await facePixels();
    assert.equal(await facePixels(beardPreview), jaw, `the face preview matches the fighter's jaw for ${style.label}`);
    for (const portrait of portraits) {
      assert.equal(await facePixels(portrait), jaw, `the minimized Face and Hair portraits show ${style.label}`);
    }
    await beardSection().locator('summary').click();
    assert.equal((await beardPreview.boundingBox()).width, 34);
    assert.equal(await facePixels(beardPreview), jaw, `the minimized portrait retains ${style.label}`);
    await expandFacialHair();
    jaws.add(jaw);
  }
  assert.equal(jaws.size, FACIAL_HAIR_STYLES.length, 'every style changes the photographed jaw');
  await page.reload();
  await openProfileChoices();
  assert.deepEqual(await pressed('Facial hair'), ['short-beard']);
  assert.equal(await swatch('Skin Tone', 'Deep').getAttribute('aria-pressed'), 'true');
  for (const summary of summaries) await summary.click();
  const deepFace = await facePixels();
  await swatch('Skin Tone', 'Light').click();
  await composite().waitFor();
  const lightFace = await facePixels();
  assert.notEqual(lightFace, deepFace, 'the skin tone changes the selected portrait');
  for (const portrait of portraits) assert.equal(await facePixels(portrait), lightFace, 'the collapsed portrait follows the skin tone');
  for (const summary of summaries) await summary.click();
  const light = await painted(stageFigure(), 'Lighter skin on the same fighter');
  for (const point of ['cheek', 'hand', 'farHand']) {
    assert.ok(light[point][0] > deep[point][0] + 12, `the skin tone changes the ${point}`);
  }
  assert.ok(near(light.chest, deep.chest, 5) && near(light.thigh, deep.thigh, 5));
  await page.getByRole('button', { name: 'Original skin tone', exact: true }).click();
  await choice('Facial hair', 'Original').click();
  checks.push('The minimized Face and Hair portraits match the selected skin tone and all five facial hair styles on the full fighter.');
  checks.push('Skin tone changes the cheek and both hands, all five facial hair choices repaint the jaw, and both choices survive reload.');
  const fittedFaces = PRESET_FACES.filter((face) => face.front);
  const fitted = fittedFaces[0];
  for (const face of fittedFaces) {
    await faceChoice(face.id).click();
    await athleteShows(stageFigure(), defaultPresetKey(face));
    assert.equal(await stageFigure().locator('.athlete-gi-patch').count(), 1, 'one jacket patch stays visible for ' + face.id);
    const white = await painted(stageFigure(), `${face.label}, white gi`);
    await swatch('Gi Jacket', NAVY).click();
    await swatch('Gi Pants', BLACK).click();
    const tinted = await painted(stageFigure(), `${face.label}, navy jacket and black pants`);
    assert.ok(white.chest[0] - tinted.chest[0] > 50 && white.thigh[0] - tinted.thigh[0] > 50);
    checkProfilePose(white, tinted, face.label);
    for (const key of ['face', 'cheek', 'belt']) assert.ok(near(white[key], tinted[key], 5), key);
    await swatch('Gi Jacket', '#f8fbff').click();
    await swatch('Gi Pants', '#f8fbff').click();
  }
  checks.push('Both jacket cuts show hands resting on the hips, open space inside the elbows, and sleeves that follow the jacket color.');
  await faceChoice(PRESET_FACES.at(-1).id).click();
  await page.reload();
  await openProfileChoices();
  assert.deepEqual(await pressed('Face'), [PRESET_FACES.at(-1).id]);
  const chosenPreset = PRESET_FACES.at(-1);
  const presetSrc = athleteBaseUrl(chosenPreset.id) ?? chosenPreset.portrait;
  await checkActiveStance(page);
  await nav('Training');
  await page.locator(`.belt-mini .mini-fighter img[src^="${presetSrc}"]`).evaluate((image) => image.decode());
  await technique('Guillotine choke');
  await selectStandingStill(page);
  assert.match(await page.locator('main .snapshot-position small').innerText(),
    chosenPreset.standing ? /your face, hair, gi and belt colors/i : /demonstration athletes/i);
  await nav('Academy');
  await page.locator(`.arena-top .fighter-card.has-portrait .mini-portrait img[src^="${presetSrc}"]`).evaluate((image) => image.decode());
  await openProfileChoices();
  await faceChoice('original').click();
  await athleteShows(stageFigure(), PUBLISHED_KEY);
  const start = await painted(stageFigure(), 'published athlete');
  assert.ok(start.crown.every((value) => value < 90), `the first athlete has dark hair on the crown (${start.crown})`);
  checks.push('All 19 faces are selectable. Each preset shows its own portrait, survives reload, and offers only its supported controls.');

  for (const face of fittedFaces.filter(({ id }) => hasFeminineBody(id))) {
    await faceChoice(face.id).click();
    await choice('Hair', 'Twisted braids').click();
    await athleteShows(stageFigure(), `${face.id}/twisted-braids/groom`);
    await faceChoice('mateo').click();
    await athleteShows(stageFigure(), 'mateo/twisted-braids/groom');
    await faceChoice(face.id).click();
    await page.getByRole('button', { name: 'Restore original hairstyle', exact: true }).click();
    await athleteShows(stageFigure(), face.id);
  }
  checks.push('The six selected faces wear their fitted gi with native and custom hair. Switching to Mateo while keeping the same hairstyle restores his own body and clothing.');

  for (const { id, label } of ATHLETE_HAIRS.filter(hair => femaleOnly.has(hair.id))) {
    await faceChoice('etta').click();
    await choice('Hair', label).click();
    assert.deepEqual(await pressed('Hair'), [id]);
    await faceChoice('dean').click();
    assert.deepEqual(await pressed('Hair'), ['fringe'], `${label} cannot carry over to Dean`);
    assert.equal(await choice('Hair', label).count(), 0);
    await athleteShows(stageFigure(), 'dean/fringe/black/none');
    assert.equal((await savedState()).fighters[0].athleteHair, 'fringe');
  }
  await page.reload();
  await openProfileChoices();
  await athleteShows(stageFigure(), 'dean/fringe/black/none');
  assert.deepEqual(await pressed('Hair'), ['fringe']);
  checks.push('Female profiles offer all 18 hairstyles. Male profiles offer 13, and switching faces replaces all five restricted styles with a saved fringe.');

  // Reuse two very different grooms across face types. Inspect the loaded
  // image on the fighter and the saved selection after a real page reload.
  await faceChoice('jelena').click();
  await page.getByRole('button', { name: 'Restore original hairstyle', exact: true }).click();
  for (const [name, id] of [['Twisted braids', 'twisted-braids'], ['360 waves', '360-waves']]) {
    await choice('Hair', name).click();
    const wanted = athleteHeadPicture({ ...fields('jelena', id, 'groom', 'none'), athleteHairStyled: true });
    const shown = stageFigure().and(page.locator(`[data-head="${wanted.key}"]`));
    await shown.locator(`img.unreal-athlete-hair[src="${wanted.hair.url}"]`).evaluate(image => image.decode());
    assert.deepEqual(await pressed('Face'), ['jelena']);
    assert.deepEqual(await pressed('Hair'), [id]);
    assert.deepEqual(await pressed('Hair color'), ['groom']);
  }
  await colorChoice('Grey').click();
  await page.reload();
  await nav('Profile');
  await athleteShows(stageFigure(), 'jelena/360-waves/grey');
  await nav('Training');
  await technique('Guillotine choke');
  const styledJelena = { ...fields('jelena', '360-waves', 'grey', 'none'), athleteHairStyled: true };
  await checkStandingHair('main', 'lead', styledJelena);
  await capture('desktop-standing-jelena-waves', { element: page.locator('main .unreal-position-still') });
  await openProfileChoices();
  await colorChoice('Original').click();
  await stageFigure().and(page.locator('[data-head="jelena/360-waves/groom"]')).locator('.unreal-athlete-hair').evaluate(image => image.decode());
  await colorChoice('Grey').click();
  await faceChoice('dean').click();
  await stageFigure().and(page.locator('[data-head="dean/360-waves/grey/none"]')).locator('.unreal-athlete-hair').evaluate(image => image.decode());
  await faceChoice('jelena').click();
  assert.doesNotMatch(await page.locator('.athlete-head-picker').innerText(), sourceNames);
  await page.getByRole('button', { name: 'Restore original hairstyle', exact: true }).click();
  await athleteShows(stageFigure(), 'jelena');
  await faceChoice('original').click();
  await choice('Hair', 'Side-swept fringe').click();
  await colorChoice('Black').click();
  await athleteShows(stageFigure(), PUBLISHED_KEY);

  // Hair: another hairstyle is a picture laid over the head; a shaved head shows skin on the crown.
  await choice('Hair', 'Buzz cut, skin fade').click();
  await athleteShows(stageFigure(), 'original/skin-fade/black/none');
  await choice('Hair', 'Shaved').click();
  await athleteShows(stageFigure(), 'original/shaved/black/none');
  assert.deepEqual(await group('Face').locator('img').evaluateAll(images => images.map(image => image.getAttribute('src'))),
    faceSources, 'face portraits keep their native framing after a hair change');
  const shaved = await painted(stageFigure(), 'shaved');
  assert.ok(shaved.crown[0] > start.crown[0] + 60, `a shaved head shows skin where the hair was (${shaved.crown} against ${start.crown})`);
  assert.ok(near(shaved.chest, start.chest, 6) && near(shaved.thigh, start.thigh, 6) && near(shaved.hand, start.hand, 6), 'a hairstyle changes nothing below the head');
  // A shaved head without a beard has no hair to color. The colors stay in use, each with a note that says so,
  // and a color chosen now is kept: it shows as soon as there is a beard.
  const described = () => group('Hair color').getByRole('button').evaluateAll((buttons) => buttons.map((button) => [button.disabled, document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent ?? null]));
  assert.deepEqual(await described(), ATHLETE_HAIR_COLORS.map(() => [false, 'Shows once you add hair or a beard.']));
  await colorChoice('Brown').click();
  assert.deepEqual(await pressed('Hair color'), ['brown']);
  await athleteShows(stageFigure(), 'original/shaved/black/none');
  await expandFacialHair();
  await choice('Facial hair', 'Stubble').click();
  await athleteShows(stageFigure(), 'original/shaved/brown/stubble');
  assert.deepEqual(await described(), ATHLETE_HAIR_COLORS.map(() => [false, null]));
  await colorChoice('Grey').click();
  await athleteShows(stageFigure(), 'original/shaved/grey/stubble');
  await choice('Hair', 'Side-swept fringe').click();
  await colorChoice('Blond').click();
  await choice('Facial hair', 'Clean-shaven').click();
  await athleteShows(stageFigure(), 'original/fringe/blond/none');
  const blond = await painted(stageFigure(), 'blond fringe');
  assert.ok(blond.crown[0] > start.crown[0] + 80 && blond.crown[0] > blond.crown[2] + 25, `blond hair is much lighter than black hair, and warm (${blond.crown} against ${start.crown})`);
  assert.ok(near(blond.cheek, start.cheek, 10), 'the face is the same face');
  await capture('desktop-original-blond-fringe');
  checks.push('Hairstyle, hair color and beard each paint their own picture over the head, in place, under the gi layers; for a shaved head without a beard the hair colors stay in use with a note, and the color chosen shows once there is a beard.');

  // Face: another face is a base picture of its own (hands and feet too), with the same choices over it.
  await faceChoice('dean').click();
  await athleteShows(stageFigure(), 'dean/fringe/blond/none');
  const dean = await painted(stageFigure(), 'Dean, blond fringe');
  assert.ok(!near(dean.hand, start.hand, 15) && !near(dean.face, start.face, 30), `another face is another face, with another skin on the hands (${JSON.stringify(dean)} against ${JSON.stringify(start)})`);
  assert.ok(near(dean.chest, start.chest, 8) && near(dean.thigh, start.thigh, 8) && near(dean.belt, start.belt, 8), 'the gi is the same gi');
  const deanThumbs = await group('Hair').locator('img').evaluateAll((pictures) => pictures.map((picture) => new URL(picture.currentSrc || picture.src).pathname));
  assert.deepEqual(deanThumbs, sharedHair.map((hair) => athleteHairThumb('dean', hair.id)), 'the hairstyle buttons show the chosen face');
  await choice('Hair', 'Coil buzz cut').click();
  await colorChoice('Black').click();
  await choice('Facial hair', 'Stubble').click();
  await athleteShows(stageFigure(), 'dean/coil-buzz/black/stubble');
  await choice('Hair', 'Short coily, low fade').click();
  await colorChoice('Grey').click();
  const chosen = 'dean/coily-fade/grey/stubble';
  await athleteShows(stageFigure(), chosen);
  await capture('desktop-dean-coily-grey-stubble');
  checks.push('Choosing the other face changes the whole athlete to that face\'s base picture, hands and feet included, and every hairstyle, color and beard is laid over it the same way.');

  // Gi colors still repaint only the gi, whatever the head.
  const whiteGi = await painted(stageFigure(), 'Dean, white gi');
  assert.ok(whiteGi.chest.every((value) => value >= 180) && whiteGi.thigh.every((value) => value >= 150), `a white gi paints white (${JSON.stringify(whiteGi)})`);
  await swatch('Gi Jacket', NAVY).click();
  const navy = await painted(stageFigure(), 'Dean, navy jacket');
  checkProfilePose(whiteGi, navy, 'Dean');
  assert.ok(navy.chest[2] - navy.chest[0] >= 30 && navy.chest[0] <= 110, `the jacket turns navy (${navy.chest})`);
  assert.ok(near(navy.thigh, whiteGi.thigh, 6) && near(navy.belt, whiteGi.belt, 6), 'the jacket color leaves the pants and belt alone');
  await swatch('Gi Pants', BLACK).click();
  const black = await painted(stageFigure(), 'Dean, navy jacket, black pants');
  assert.ok(black.thigh.every((value) => value <= 80), `the pants turn black (${black.thigh})`);
  assert.ok(near(black.chest, navy.chest, 6) && near(black.belt, whiteGi.belt, 6), 'the pants color leaves the jacket and belt alone');
  for (const point of ['crown', 'cheek', 'hand', 'farHand']) assert.ok(near(black[point], whiteGi[point], 5) && near(navy[point], whiteGi[point], 5), `gi colors never tint the ${point}`);
  await athleteShows(stageFigure(), chosen);
  await capture('desktop-dean-navy-jacket-black-pants');
  checks.push('With another face and hairstyle chosen, a jacket color and a pants color still repaint only that garment; head, hands and belt are unchanged.');

  // Saved on the device, and still there after a reload.
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key) ?? '{}').fighters?.[0]?.athleteBeard === 'stubble' && JSON.parse(localStorage.getItem(key)).fighters[0].giPants === '#151922', STORAGE_KEY);
  const first = (await savedState()).fighters[0];
  assert.deepEqual([first.look, first.athleteFace, first.athleteHair, first.athleteHairColor, first.athleteBeard, first.giTop, first.giPants], ['unreal', 'dean', 'coily-fade', 'grey', 'stubble', NAVY, BLACK]);
  await page.reload();
  await openProfileChoices();
  await athleteShows(stageFigure(), chosen);
  assert.deepEqual([await pressed('Face'), await pressed('Hair'), await pressed('Hair color'), await pressed('Facial hair')], [['dean'], ['coily-fade'], ['grey'], ['stubble']]);
  assert.equal(await swatch('Gi Pants', BLACK).getAttribute('aria-pressed'), 'true');
  assert.ok(near((await painted(stageFigure(), 'after reload')).chest, black.chest, 6));
  checks.push('Face, hair, hair color, beard and gi colors are saved on the device and return after a reload.');

  // The same athlete everywhere the player's athlete is drawn.
  await checkActiveStance(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await nav('Overview');
  await athleteShows(page.locator('.hero-stage.has-athlete .hero-athlete .unreal-athlete'), chosen);
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await page.locator('.combat-card video').getAttribute('src'), '/assets/home/faceoff.mp4', 'the fixed Overview faceoff remains available after changing the player’s head');
  await nav('Lab');
  await athleteShows(page.locator('.position-lab-portrait .unreal-athlete'), chosen);
  await nav('Training');
  await athleteShows(page.locator('.belt-mini .unreal-athlete.mini-fighter'), chosen);
  await technique('Guillotine choke');
  const trainingRole = await stillShows('main', chosen, BLACK);
  assert.equal(trainingRole, 'lead', 'the player leads the guillotine reference');
  const trainingStage = page.locator('main .grappling-snapshot-stage');
  assert.match(await trainingStage.locator('.snapshot-position').innerText(), /^Standing\s+Unreal Engine · your face, hair, gi and belt colors$/);
  await trainingStage.scrollIntoViewIfNeeded();
  await capture('desktop-training-standing', { fullPage: false });
  await technique('Standing headlock defense');
  const headlockRole = await stillShows('main', chosen, BLACK);
  assert.equal(headlockRole, 'other', 'the player defends the standing headlock');
  await trainingStage.scrollIntoViewIfNeeded();
  await capture('desktop-training-standing-headlock', { fullPage: false });
  report.training = { playerPlaceInStandingHeadlock: headlockRole };
  await nav('Insights');
  await athleteShows(page.locator('.progress-profile-art .unreal-athlete'), chosen);
  checks.push('The top bar portrait, Overview hero, Lab header, Training figure and standing picture, and Insights rank path show the chosen head. Scenario Readiness keeps the faceoff video.');

  // The Academy shows both portraits and animates the standing start.
  await nav('Academy');
  const scoreboard = page.locator('.arena-top');
  await athleteShows(scoreboard.locator('.fighter-card.has-portrait:not(.reverse) .mini-portrait .unreal-athlete'), chosen);
  const portrait = await scoreboard.locator('.mini-portrait').evaluateAll((portraits) => portraits.map((element) => { const box = element.getBoundingClientRect(); return { width: box.width, height: box.height, radius: getComputedStyle(element).borderRadius, hidden: element.getAttribute('aria-hidden'), reverse: element.closest('.fighter-card').classList.contains('reverse') }; }));
  await athleteShows(scoreboard.locator('.fighter-card.reverse .mini-portrait .unreal-athlete'), PUBLISHED_KEY);
  assert.deepEqual(portrait.map(item => item.reverse), [false, true], 'each saved Unreal athlete has a portrait on their own side');
  for (const item of portrait) {
    assert.ok(item.width >= 40 && Math.abs(item.width - item.height) < 0.5 && item.radius === '50%', `a round portrait on each side (${JSON.stringify(item)})`);
    assert.equal(item.hidden, 'true', 'the adjacent name identifies the athlete');
  }
  assert.equal(await scoreboard.locator('.snapshot-kit').count(), 0);
  await scoreboard.scrollIntoViewIfNeeded();
  await capture('desktop-arena-scoreboard', { fullPage: false });
  await page.getByRole('button', { name: 'START', exact: true }).click();
  const stance = page.locator('.mat-window ' + stanceStage);
  await canvasFrame(page, '.mat-window', 'side', 0);
  assert.equal(await stance.getByRole('button', { name: 'Play', exact: true }).count(), 1);
  assert.equal(await page.locator('.mat-window video, .mat-window .grappling-snapshot-stage').count(), 0);
  assert.equal(await page.getByRole('button', { name: /^(Your fighters|Stance animation)$/ }).count(), 0);
  checks.push('START shows the personalized stance without a view switch. Reduced motion keeps the first frame ready to play.');
  await desktop.close();

  // A normal visit on a phone, using a haircut saved before this standing update.
  const mobileFighter = { ...fields('celeste', 'braided-updo', 'brown', 'none'), athleteHairStyled: true };
  const roster = savedFighter(mobileFighter);
  roster.fighters.push({ ...roster.fighters[0], ...styledJelena, id: 'second-athlete', name: 'Second Athlete' });
  roster.fighters.push({ id: 'original-athlete', name: 'Original Athlete', look: 'unreal' });
  roster.npcs = [{ id: 'standing-rival', name: 'Standing Rival', look: 'classic', gender: 'boy' }];
  const edited = await styleRival(roster);
  const [mobileRival] = edited.npcs;
  const styledPhone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'no-preference' }, edited);
  const greetingFiles = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/match_greeting/') && path.endsWith('.mp4')) greetingFiles.push(path);
  });
  await page.goto(`${base}/?studies=off&stancePlayer=legacy`);
  await nav('Training');
  await technique('Guillotine choke');
  await checkStandingHair('main', 'lead', mobileFighter, mobileRival);
  const rivalBelt = page.locator('main .unreal-position-still [data-layer="otherBelt"]');
  assert.equal(await rivalBelt.evaluate((layer) => getComputedStyle(layer).backgroundColor), rgb(beltColors.blue));
  await nav('Academy');
  async function mobileOpening() {
    await page.getByRole('button', { name: 'START', exact: true }).click();
    await page.locator('.mat-window [data-move="match_greeting"]').getByRole('button', { name: 'Skip', exact: true }).click();
    await waitForMovingStance(page, { moveId: 'standing_stance', camera: 'side' });
    return canvasFrame(page, '.mat-window', 'side', 0);
  }
  const updo = await mobileOpening();
  await chooseFighter(page, 'original-athlete');
  const original = await mobileOpening();
  assert.notDeepEqual(original, updo, 'switching fighters changes the same frame of the stance');
  await athleteShows(page.locator('.arena-top .fighter-card.reverse .mini-portrait .unreal-athlete'), 'isaiah/twisted-braids/blond');
  checks.push('The NPC editor saves Isaiah’s blond twists and blue belt. A player using the default Unreal face sees the edited opponent in the standing opener.');
  await chooseFighter(page, 'second-athlete');
  const waves = await mobileOpening();
  assert.notDeepEqual(waves, original);
  assert.notDeepEqual(waves, updo);
  assert.deepEqual(greetingFiles, [], 'a personalized opening never loads the fixed-cast greeting movie');
  const karate = page.getByRole('radio', {name:'Karate Stance',exact:true});
  const karateCard = page.locator('label').filter({has:karate});
  for (const action of ['select','reselect']) {
    await karateCard.tap();
    const motion = page.locator('.mat-window '+stanceStage+'[data-move="stance_karate"]');
    await waitForMovingStance(page, { moveId: 'stance_karate', camera: 'side' });
    assert.equal(await motion.locator('video').count(),0);
    assert.equal(await karate.isChecked(), true, action);
    assert.equal(await page.getByRole('group', { name: 'Standing view', exact: true }).count(), 0, action);
  }

  await chooseFighter(page, roster.selectedFighterId);
  await page.goto(`${base}/?engine=snapshot`);
  await nav('Training');
  await technique('Standing headlock defense');
  await checkStandingHair('main', 'other', mobileFighter, mobileRival);
  assert.ok(await fits());
  await capture('phone-standing-celeste-updo', { element: page.locator('main .unreal-position-still') });
  await openProfileChoices();
  await choice('Hair', 'Shaved').click();
  await stageFigure().and(page.locator('.is-ready[data-head="celeste/shaved"]')).waitFor();
  await page.goto(`${base}/?studies=off&stancePlayer=legacy`);
  await nav('Academy');
  assert.notDeepEqual(await mobileOpening(), updo, 'the newly shaved head repaints the stance after reload');
  await styledPhone.close();
  checks.push('Saved hairstyles appear in both Training roles and the Academy opener. Switching fighters preserves each look, and a shaved selection survives reload.');

  const savedRyu = { ...mobileRival, id: 'npc-ryu' };
  const orderedRivals = [{ ...savedRyu, id: 'first-rival', name: 'First rival', athleteHair: 'shaved' }, savedRyu];
  const trainingWithRyu = await open({ viewport: { width: 390, height: 844 } }, { ...edited, selectedOpponentId: 'removed-rival', npcs: orderedRivals });
  await page.goto(`${base}/?studies=off&stancePlayer=legacy`);
  await nav('Academy');
  assert.equal(await selectedOpponentId(page), 'first-rival', 'a retired opponent falls back to the first available rival');
  const firstPair = await canvasFrame(page,'.mat-window','side',0);
  await chooseOpponent(page, savedRyu.id);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('jiuquest:v1')).selectedOpponentId === 'npc-ryu');
  const selectedPair = await canvasFrame(page,'.mat-window','side',0);
  assert.notDeepEqual(firstPair, selectedPair, 'selecting the second rival changes the painted standing scene');
  await nav('Training');
  await technique('Guillotine choke');
  assert.deepEqual(await canvasFrame(page,'main','side',0), selectedPair, 'Training animates the pair selected in Academy');
  await page.reload();
  await nav('Training');
  await technique('Guillotine choke');
  assert.deepEqual(await canvasFrame(page,'main','side',0), selectedPair, 'Training restores that opponent after reload');
  await checkStandingHair('main', 'lead', mobileFighter, savedRyu);
  await trainingWithRyu.close();
  checks.push('Choosing the second rival in Academy changes the rendered pair and persists into Training after reload. A removed rival falls back to the first remaining opponent.');

  const oldPlayer = { id: 'classic-player', name: 'Returning player', look: 'classic', gender: 'girl', hairStyle: 'braided top' };
  async function migratedOpeningWith(rival) {
    const context = await open({ viewport: { width: 390, height: 844 } },
      { ...edited, selectedFighterId: oldPlayer.id, fighters: [oldPlayer], npcs: [rival] });
    try {
      await page.goto(`${base}/`);
      await nav('Academy');
      const [player] = (await savedState()).fighters;
      assert.deepEqual([player.id, player.look, player.athleteFace], [oldPlayer.id, 'unreal', 'tuya']);
      await page.getByRole('button', { name: 'START', exact: true }).click();
      const image = await canvasFrame(page, '.mat-window', 'side', 0);
      assert.equal(await page.locator('.mat-window video').count(), 0);
      return image;
    } finally { await context.close(); }
  }
  const withTwists = await migratedOpeningWith(mobileRival);
  const withShavedRival = await migratedOpeningWith({ ...mobileRival, athleteHair: 'shaved' });
  assert.notDeepEqual(withTwists, withShavedRival, 'the rival haircut changes the personalized stance after migration');
  checks.push('A migrated player sees the edited rival’s haircut in the first frame of the standing animation.');

  const standingFaces = PRESET_FACES.filter((face) => face.standing);
  report.standingPresets = [];
  for (const face of standingFaces) {
    const leadProfile = await open({ viewport: { width: 1440, height: 1000 } },
      savedFighter({ athleteFace: face.id }, { giTop: NAVY, giPants: BLACK }));
    await page.goto(`${base}/?engine=snapshot`);
    await nav('Training');
    await technique('Guillotine choke');
    assert.equal(await stillShows('main', face.id, BLACK, NAVY), 'lead');
    const caption = await page.locator('main .snapshot-position small').innerText();
    assert.equal(caption, 'Unreal Engine · your face, hair, gi and belt colors');
    assert.doesNotMatch(caption, sourceNames);
    assert.doesNotMatch(await page.locator('main .unreal-position-still').getAttribute('aria-label'), sourceNames);
    if (face === standingFaces[0]) {
      await capture(`desktop-standing-${face.id}-lead`, { element: page.locator('main .grappling-snapshot-stage') });
    }
    await leadProfile.close();

    const otherProfile = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
      savedFighter({ athleteFace: face.id }, { giTop: NAVY, giPants: BLACK }));
    await page.goto(`${base}/?engine=snapshot`);
    await nav('Training');
    await technique('Standing headlock defense');
    assert.equal(await stillShows('main', face.id, BLACK, NAVY), 'other');
    assert.ok(await fits());
    if (face === standingFaces.at(-1)) {
      const dismiss = page.getByRole('button', { name: 'Dismiss notification', exact: true });
      if (await dismiss.isVisible()) await dismiss.click();
      await capture(`phone-standing-${face.id}-other`, { element: page.locator('main .grappling-snapshot-stage') });
    }
    await otherProfile.close();
    report.standingPresets.push(face.id);
  }
  if (standingFaces.length) checks.push(`All ${standingFaces.length} fitted standing faces display in both Training roles on desktop and mobile with independent gi and rank belt layers.`);

  if (fitted) {
    blocked = athleteJacketUrl(fitted.id);
    const missingJacket = await open({ viewport: { width: 390, height: 844 } }, savedFighter({ athleteFace: fitted.id }));
    await page.goto(`${base}/?engine=snapshot`);
    await nav('Profile');
    const portrait = stageFigure().locator(`img[src="${fitted.portrait}"]`);
    await portrait.evaluate(image => image.decode());
    assert.doesNotMatch(await portrait.getAttribute('alt'), sourceNames);
    assert.equal(await stageFigure().getAttribute('data-head'), fitted.id);
    await page.unroute(isBlockedAsset);
    await stageFigure().locator(`img[src^="${athleteBaseUrl(fitted.id)}"]`).evaluate((image) => image.decode());
    await athleteShows(stageFigure(), fitted.id);
    await missingJacket.close();
    blocked = null;
  }

  // ---- Where the Unreal athlete cannot be shown: the classic picture follows the chosen hair ----
  // Under mount has no Unreal picture, so the classic one is drawn; it takes the nearest classic hairstyle and hair
  // color from the chosen head (src/unreal/athleteStandIn.js). A beard has no classic counterpart.
  const classicPicture = async (head) => {
    const context = await open({ viewport: { width: 1440, height: 1000 } }, savedFighter(head));
    await page.goto(`${base}/?engine=snapshot`);
    await nav('Training');
    await technique('Trap and Roll Escape standard');
    const stage = page.locator('main .grappling-snapshot-stage[data-position="mount"][data-picture="classic"][data-ready="ready"]');
    await stage.waitFor({ timeout: 30000 });
    assert.match(await stage.locator('.snapshot-position').innerText(), /Classic art · your gi colors, hair color and a similar haircut$/);
    const picture = await stage.locator('canvas.snapshot-canvas').evaluate((canvas) => canvas.toDataURL('image/png'));
    await context.close();
    return picture;
  };
  const classicBlack = await classicPicture(fields('original', 'fringe', 'black', 'none'));
  assert.ok(classicBlack.length > 20000, 'the classic picture was drawn');
  assert.notEqual(await classicPicture(fields('original', 'fringe', 'blond', 'none')), classicBlack, 'another hair color repaints the classic picture');
  assert.notEqual(await classicPicture(fields('original', 'shaved', 'black', 'none')), classicBlack, 'another hairstyle repaints the classic picture');
  assert.notEqual(await classicPicture(fields('dean', 'fringe', 'black', 'none')), classicBlack, 'another face repaints the classic picture (its skin tone)');
  assert.equal(await classicPicture(fields('original', 'fringe', 'black', 'stubble')), classicBlack, 'a beard has no classic counterpart: the same picture');
  checks.push('Where only the classic picture exists (under mount), it is drawn with the chosen hair color, the nearest hairstyle and the face\'s skin tone, and its caption says so.');

  // ---- A head whose picture cannot load is never painted in part ----
  // Only the picture laid over the head is missing: the chosen face stays, as its base picture shows it.
  const deanBase = athleteHeadKey({ face: 'dean', ...athleteFace('dean').base });
  blocked = headFile('dean/skin-fade/brown/none');
  const broken = await open({ viewport: { width: 1440, height: 1000 } }, savedFighter(fields('dean', 'skin-fade', 'brown', 'none')));
  await page.goto(`${base}/?engine=snapshot`);
  await openProfileChoices();
  await athleteShows(stageFigure(), deanBase);
  assert.equal(await stageFigure().locator('img.unreal-athlete-head').count(), 0, 'no part of the missing head is painted');
  assert.deepEqual([await pressed('Face'), await pressed('Hair'), await pressed('Hair color')], [['dean'], ['skin-fade'], ['brown']], 'the choice itself is kept');
  // The athlete shows another head than the pressed buttons: it keeps its sign that it is working on it.
  assert.equal(await stageFigure().evaluate((element) => element.classList.contains('is-changing')), true, 'while the picture is still to be tried again the athlete is marked as changing');
  // The file is tried again by itself: once it can load, the chosen head shows without another press.
  await page.unroute(isBlockedAsset);
  await athleteShows(stageFigure(), 'dean/skin-fade/brown/none');
  await checkActiveStance(page);
  await page.waitForFunction(() => !document.querySelector('.profile-stage .unreal-athlete-stage-figure').classList.contains('is-changing'));
  checks.push('If only the picture over a chosen head cannot load, the chosen face shows as its base picture has it and the choice is kept; the picture is tried again and shows once it loads.');
  await broken.close();
  // The face's own base is missing: the published athlete stands in, whole.
  blocked = athleteBaseUrl('dean');
  const noBase = await open({ viewport: { width: 1440, height: 1000 } }, savedFighter(fields('dean', 'skin-fade', 'brown', 'none')));
  await page.goto(`${base}/?engine=snapshot`);
  await openProfileChoices();
  await stageFigure().and(page.locator('.is-ready[data-head="published"]')).waitFor({ timeout: 30000 });
  const standIn = await stageFigure().evaluate((element) => ({
    base: new URL(element.querySelector(':scope > img:not(.unreal-athlete-head)').currentSrc).pathname,
    heads: element.querySelectorAll('img.unreal-athlete-head').length,
    jacket: new URL(getComputedStyle(element.querySelector('[data-layer="jacket"]')).backgroundImage.replace(/^url\(["']?|["']?\)$/g, '')).pathname,
  }));
  assert.deepEqual(standIn, { base: UNREAL_ATHLETE.layers.base, heads: 0, jacket: UNREAL_ATHLETE.layers.jacket }, 'the published athlete with its own jacket layer, and no head of the other face');
  assert.deepEqual(await pressed('Face'), ['dean'], 'the choice itself is kept');
  checks.push('If the base picture of a chosen face cannot load, the published athlete stands in whole and the choice is kept.');
  await noBase.close();
  // The published base fails, for the page's own image too (its address is the same before and after). Once it can
  // load, the next try paints the whole chosen athlete: the body is not left blank under a head.
  blocked = UNREAL_ATHLETE.layers.base;
  const noBody = await open({ viewport: { width: 1440, height: 1000 } }, savedFighter(fields('original', 'skin-fade', 'brown', 'stubble')));
  await page.goto(`${base}/?engine=snapshot`);
  await nav('Profile');
  await stageFigure().and(page.locator('.is-ready[data-head="published"]')).waitFor({ timeout: 30000 });
  assert.equal(await stageFigure().locator(':scope > img:not(.unreal-athlete-head)').evaluate((image) => image.naturalWidth), 0, 'the base picture did not load');
  await page.unroute(isBlockedAsset);
  await athleteShows(stageFigure(), 'original/skin-fade/brown/stubble');
  assert.ok(await stageFigure().locator(':scope > img:not(.unreal-athlete-head)').evaluate((image) => image.complete && image.naturalWidth === 900), 'the body is painted again under the chosen head');
  checks.push('A base picture that failed in the page is painted again by the next try that succeeds, so a head never stays over a blank body.');
  await noBody.close();
  blocked = standingHeadUrl('lead', 'original/skin-fade/brown/stubble');
  const brokenStill = await open({ viewport: { width: 1440, height: 1000 } }, savedFighter(fields('original', 'skin-fade', 'brown', 'stubble')));
  await page.goto(`${base}/?studies=off`);
  await nav('Training');
  await technique('Guillotine choke');
  await selectStandingStill(page);
  await page.waitForFunction(() => { const element = document.querySelector('main .grappling-snapshot-stage'); return element?.dataset.ready === 'ready' && element.dataset.picture === 'classic'; }, null, { timeout: 30000 });
  checks.push('If the head of the standing picture cannot load, the stage shows the classic picture, never another face.');
  await brokenStill.close();
  blocked = null;

  blocked = standingHeadPictures(STILL, { lead: styledJelena }).hairs[0].url;
  const missingGroom = await open({ viewport: { width: 390, height: 844 } }, savedFighter(styledJelena));
  await page.goto(`${base}/?engine=snapshot`);
  await nav('Training');
  await technique('Guillotine choke');
  await selectStandingStill(page);
  await page.locator('main .grappling-snapshot-stage[data-ready="ready"][data-picture="classic"]').waitFor();
  await page.unroute(isBlockedAsset);
  blocked = null;
  await nav('Profile');
  await nav('Training');
  await technique('Guillotine choke');
  await checkStandingHair('main', 'lead', styledJelena);
  await missingGroom.close();
  checks.push('A missing standing groom falls back to classic art. Returning to the stage retries it and restores the selected haircut.');

  // ---- A fighter saved before the choices existed is the published athlete ----
  const older = await open({ viewport: { width: 1440, height: 1000 } }, savedFighter({}, { giTop: '#b61f2b' }));
  await page.goto(`${base}/?engine=snapshot`);
  await openProfileChoices();
  await athleteShows(stageFigure(), PUBLISHED_KEY);
  assert.deepEqual([await pressed('Face'), await pressed('Hair'), await pressed('Hair color'), await pressed('Facial hair')], [['original'], ['fringe'], ['black'], ['none']]);
  const red = await painted(stageFigure(), 'older save, red jacket');
  assert.ok(red.chest[0] > red.chest[2] + 60, `its saved gi color is kept (${red.chest})`);
  checks.push('A fighter saved before the head choices loads as the published athlete with its saved gi colors.');
  await older.close();

  // ---- Phones ----
  if (fitted) {
    const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, stockRoster);
    await page.goto(`${base}/?engine=snapshot`);
    await openProfileChoices();
    for (const face of fittedFaces) {
      await faceChoice(face.id).tap();
      await athleteShows(stageFigure(), defaultPresetKey(face));
      const preview = page.locator('.gi-colors .gi-colors-athlete');
      await athleteShows(preview, defaultPresetKey(face));
      await swatch('Gi Jacket', NAVY).tap();
      await swatch('Gi Pants', BLACK).tap();
      const tints = await preview.locator('.unreal-athlete-layer').evaluateAll((layers) =>
        Object.fromEntries(layers.map((layer) => [layer.dataset.layer, getComputedStyle(layer).backgroundColor])));
      assert.equal(tints.jacket, rgb(NAVY));
      assert.equal(tints.pants, rgb(BLACK));
      assert.ok(await fits(), `${face.label} fits on the phone`);
      await swatch('Gi Jacket', '#f8fbff').tap();
      await swatch('Gi Pants', '#f8fbff').tap();
    }
    await phone.close();
  }
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 700 }]) {
    const phone = await open({ viewport, isMobile: true, hasTouch: true }, savedFighter(fields('dean', 'skin-fade', 'brown', 'none')));
    await page.goto(`${base}/?engine=snapshot`);
    await openProfileChoices();
    await athleteShows(stageFigure(), 'dean/skin-fade/brown/none');
    const picker = page.locator('.athlete-head-picker');
    await picker.scrollIntoViewIfNeeded();
    const buttons = await picker.locator('button[data-option]').evaluateAll((all) => all.map((button) => { const box = button.getBoundingClientRect(); return { option: button.dataset.option, width: box.width, height: box.height, right: box.right, left: box.left }; }));
    assert.equal(buttons.length, ATHLETE_FACES.length + sharedHair.length + ATHLETE_HAIR_COLORS.length + FACIAL_HAIR_STYLES.length);
    for (const button of buttons) {
      assert.ok(button.height >= 44 && button.width >= 44, `${button.option} is easy to tap (${Math.round(button.width)} by ${Math.round(button.height)})`);
      assert.ok(button.left >= 0 && button.right <= viewport.width + 0.5, `${button.option} is on screen`);
    }
    await choice('Hair', 'Double buns').tap();
    const originalColor = colorChoice('Original');
    assert.ok(await originalColor.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
      `Original color fits at ${viewport.width}px`);
    await originalColor.tap();
    await stageFigure().and(page.locator('[data-head="dean/updo-buns/groom/none"]')).locator('.unreal-athlete-hair').evaluate(image => image.decode());
    await colorChoice('Brown').tap();
    await choice('Hair', 'Coil buzz cut').tap();
    await athleteShows(stageFigure(), 'dean/coil-buzz/brown/none');
    const [faceSummary, hairSummary] = pictureSummaries();
    const grids = async () => Promise.all(['face', 'hair'].map(part =>
      picker.locator(`.athlete-head-section[data-part="${part}"] .athlete-head-options`).isVisible()));
    assert.deepEqual(await grids(), [true, true], 'choosing a haircut keeps the expanded grids open');
    await faceSummary.tap();
    assert.deepEqual(await grids(), [false, true], 'closing Face leaves Hair open');
    await hairSummary.tap();
    assert.deepEqual(await grids(), [false, false], 'both grids can be minimized together');
    for (const summary of [faceSummary, hairSummary]) {
      const portrait = summary.locator('.head-choice-preview');
      await checkSummaryPortrait(summary, portrait);
      await athleteShows(portrait.locator('.unreal-athlete'), 'dean/coil-buzz/brown/none');
    }
    await faceSummary.locator('.head-choice-preview').tap();
    assert.deepEqual(await grids(), [true, false], 'opening Face leaves Hair closed');
    assert.equal(await faceSummary.locator('.head-choice-preview').isVisible(), false);
    await hairSummary.locator('.head-choice-preview').tap();
    assert.deepEqual(await grids(), [true, true]);
    assert.equal(await hairSummary.locator('.head-choice-preview').isVisible(), false);
    assert.deepEqual([await pressed('Face'), await pressed('Hair')], [['dean'], ['coil-buzz']],
      'opening and closing the picture grids keeps the chosen face and haircut');
    // The face preview stays with the facial hair options as the player changes styles.
    const preview = await facialHairPreview();
    await preview.scrollIntoViewIfNeeded();
    assert.equal(await preview.isVisible(), true);
    await athleteShows(preview.locator('.unreal-athlete'), 'dean/coil-buzz/brown/none');
    await choice('Facial hair', 'Stubble').tap();
    await athleteShows(preview.locator('.unreal-athlete'), 'dean/coil-buzz/brown/stubble');
    const beardSummary = beardSection().locator('summary');
    await beardSummary.tap();
    await checkSummaryPortrait(beardSummary, preview);
    await athleteShows(preview.locator('.unreal-athlete'), 'dean/coil-buzz/brown/stubble');
    assert.equal(await group('Facial hair').isVisible(), false);
    assert.match(await beardSummary.innerText(), /stubble/i);
    assert.deepEqual(await grids(), [true, true], 'closing Facial hair leaves the other grids open');
    await preview.tap();
    assert.deepEqual(await pressed('Facial hair'), ['stubble'], 'reopening Facial hair keeps the selection');
    assert.equal(await preview.isVisible(), true);
    await faceSummary.tap();
    await hairSummary.tap();
    await colorChoice('Blond').tap();
    await athleteShows(preview.locator('.unreal-athlete'), 'dean/coil-buzz/blond/stubble');
    for (const summary of [faceSummary, hairSummary]) {
      await athleteShows(summary.locator('.head-choice-preview .unreal-athlete'), 'dean/coil-buzz/blond/stubble');
    }
    const previewBox = await preview.boundingBox();
    assert.ok(previewBox.width >= 70 && Math.abs(previewBox.width - previewBox.height) < 1 && previewBox.x >= 0 && previewBox.x + previewBox.width <= viewport.width, `the head preview is a square on screen (${JSON.stringify(previewBox)})`);
    await checkColorRows();
    // the small copy beside the gi swatches shows the same head
    const copy = page.locator('.gi-colors-athlete');
    await copy.scrollIntoViewIfNeeded();
    await athleteShows(copy, 'dean/coil-buzz/blond/stubble');
    assert.equal(await fits(), true, `${viewport.width}-pixel Profile must not scroll sideways`);
    layouts.push({ viewport, picker: await picker.boundingBox(), buttons: buttons.length });
    await picker.scrollIntoViewIfNeeded();
    await capture(`phone-${viewport.width}`, { fullPage: false });
    await nav('Training');
    await athleteShows(page.locator('.belt-mini .unreal-athlete.mini-fighter'), 'dean/coil-buzz/blond/stubble');
    assert.equal(await fits(), true, `${viewport.width}-pixel Training must not scroll sideways`);
    // The Academy scoreboard: the portrait stands above the name, and both names end on the same line.
    await nav('Academy');
    await athleteShows(page.locator('.arena-top .fighter-card.has-portrait:not(.reverse) .mini-portrait .unreal-athlete'), 'dean/coil-buzz/blond/stubble');
    const cards = await page.locator('.arena-top .fighter-card').evaluateAll((all) => all.map((card) => {
      const name = card.querySelector('strong'), belt = card.querySelector('small'), picture = card.querySelector('.mini-portrait');
      const lineHeight = parseFloat(getComputedStyle(name).lineHeight);
      return { left: card.getBoundingClientRect().left, right: card.getBoundingClientRect().right, nameTop: name.getBoundingClientRect().top, nameLines: Math.round(name.getBoundingClientRect().height / lineHeight), nameFits: name.scrollWidth <= name.clientWidth + 1, beltBottom: belt.getBoundingClientRect().bottom, portrait: picture ? picture.getBoundingClientRect().width : null, portraitAbove: picture ? picture.getBoundingClientRect().bottom <= name.getBoundingClientRect().top + 0.5 : null };
    }));
    assert.ok(cards[0].portrait >= 32 && cards[0].portraitAbove === true, `the portrait stands above the player's name (${JSON.stringify(cards[0])})`);
    assert.ok(Math.abs(cards[0].beltBottom - cards[1].beltBottom) < 1, `both sides end on the same line (${cards[0].beltBottom} and ${cards[1].beltBottom})`);
    for (const card of cards) assert.ok(card.nameFits && card.left >= 0 && card.right <= viewport.width + 0.5, `a name in the scoreboard is on screen and not cut (${JSON.stringify(card)})`);
    assert.equal(await fits(), true, `${viewport.width}-pixel Academy must not scroll sideways`);
    await page.locator('.arena-top').scrollIntoViewIfNeeded();
    await capture(`phone-${viewport.width}-arena`, { fullPage: false });
    await phone.close();
  }
  checks.push('Face, Hair and Facial hair start collapsed on every Profile visit. At 390 and 320 pixels their 34px portraits follow hair color changes, open independently and retain the selected styles.');
  checks.push('At 390 and 320 pixels every head button is at least 44 pixels each way and on screen, a tap changes the athlete and the head preview beside hair color and beard, the hair colors keep one line, the Academy scoreboard shows the portrait above the name, and nothing scrolls sideways.');

  // ---- Windows between a phone and a desktop ----
  // From 761 pixels the Academy has two columns, and from 981 pixels it stands beside the technique list: in both
  // its scoreboard is narrower than on a wide phone. 600 pixels is a wide phone or a small tablet.
  for (const width of [600, 768, 820, 1000]) {
    const tablet = await open({ viewport: { width, height: 1024 } }, savedFighter(fields('dean', 'skin-fade', 'brown', 'stubble'), { name: 'New Challenger' }));
    await page.goto(`${base}/?engine=snapshot`);
    await nav('Profile');
    await athleteShows(stageFigure(), 'dean/skin-fade/brown/stubble');
    await checkColorRows();
    await expandFacialHair();
    const beardLines = await group('Facial hair').locator('button strong').evaluateAll((all) => all.map((label) => Math.round(label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight))));
    assert.deepEqual(beardLines, FACIAL_HAIR_STYLES.map(() => 1), 'each beard name is on one line');
    await nav('Academy');
    await athleteShows(page.locator('.arena-top .fighter-card.has-portrait:not(.reverse) .mini-portrait .unreal-athlete'), 'dean/skin-fade/brown/stubble');
    const names = await page.locator('.arena-top .fighter-card strong').evaluateAll((all) => all.map((name) => ({ text: name.textContent.trim(), lines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)) })));
    // a name may take one line per word; more lines than words means a word broke inside
    for (const name of names) assert.ok(name.lines <= name.text.split(/\s+/).length, `at ${width} pixels "${name.text}" breaks between words, not inside one (${name.lines} lines)`);
    assert.equal(await fits(), true, `${width}-pixel Academy must not scroll sideways`);
    if (width === 768) { await page.locator('.arena-top').scrollIntoViewIfNeeded(); await capture('tablet-768-arena', { fullPage: false }); }
    await tablet.close();
  }
  checks.push('At 600, 768, 820 and 1000 pixels a two-word name in the Academy scoreboard breaks between its words, and the four hair colors and both beard names keep one line.');

  assert.deepEqual(errors, []);
  report.standingAnimation = await verifyStandingAppearance({ browser, base, artifacts });
  checks.push('Side and Front animate both saved athletes. Independent face, haircut, skin and garment edits change the intended fighter in the moving pixels.');
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every head picture must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, layouts, samples: samples.length, images: images.length, artifacts }, null, 2));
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
