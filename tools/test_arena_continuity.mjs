// Test the visible pair at each exchange boundary. Isolate both player
// progress and availability even when checking a published release.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { playToMount } from './arena_mount.mjs';

const address = process.env.JIUQUEST_PREVIEW_URL;
const server = address ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-continuity', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function run(mobile) {
  const origin = address || 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile,
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(45000);
  const ids = mobile ? ['hip-toss', 'americana-armlock'] : ['hip-toss', 'trap-roll-escape', 'elevator-sweep', 'americana-armlock'];
  const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: ids.includes(move.id) }]));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (request.url().startsWith('https://raw.githubusercontent.com/bcastle1/Jiu-Quest/') &&
        url.pathname.includes('/public/assets/profile-orbit/')) return route.continue();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (url.origin !== new URL(origin).origin || /\.(?:mp3|wav|ogg|m4a|jqm)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ ids, difficulty, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test', watchedTechniques: ids,
        look: 'unreal', athleteFace: 'cameron', athleteHairStyled: true, athleteHair: '360-waves',
        athleteHairColor: 'brown', athleteFacialHair: 'stubble', athleteSkinTone: '#a86b4d',
        progress: Object.fromEntries(ids.map(id => [id, id === 'hip-toss' ? 5 : 50])) }],
      npcs: [{ id: 'rival', name: 'Rival', difficulty, look: 'unreal', athleteFace: 'tuya' }],
      adminSettings: { algorithm: { npcVariance: 0 } },
    }));
  }, { ids, availability, difficulty: mobile ? 42 : 55 });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  // Use the scripted active reply instead of the optional position hold.
  await page.evaluate(() => { Math.random = () => 0.05; });
  const press = label => page.getByRole('button', { name: label, exact: true }).click();
  const choose = name => page.locator('.combat-moves button:enabled').filter({ has: page.getByText(name, { exact: true }) }).click();
  const prepare = () => press('Prepare Next Action');
  const clip = page.locator('.mat-window [data-kind="technique"]');
  const film = clip.locator('canvas.study-cast-canvas[data-ready="true"][data-setting="indoor-dojo"]');
  const pose = page.locator('.mat-window .arena-pair-canvas[data-ready="true"][data-setting="indoor-dojo"]');
  const outcome = page.locator('.arena-outcome');
  async function checkClearView() {
    const overlap = await page.locator('.mat-window .unreal-clip-viewport').evaluate(viewport => {
      const mat = viewport.getBoundingClientRect();
      const labels = viewport.parentNode.querySelectorAll('.unreal-clip-heading, .unreal-clip-legend, button');
      return [...labels].filter(label => {
        const box = label.getBoundingClientRect();
        return Math.min(box.right, mat.right) - Math.max(box.left, mat.left) > .5
          && Math.min(box.bottom, mat.bottom) - Math.max(box.top, mat.top) > .5;
      }).map(label => label.className);
    });
    assert.deepEqual(overlap, [], 'both fighters have the full picture clear of controls');
  }
  async function execute(id, correct = true) {
    const { name, steps } = allMoves.find(move => move.id === id);
    await choose(name);
    const cards = page.locator('.order-stack .order-card');
    const desired = correct ? steps : [...steps].reverse();
    for (const [target, step] of desired.entries()) {
      const from = (await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(from >= target);
      for (let i = from; i > target; i--) await cards.nth(i).getByRole('button', { name: /^Move step \d+ up/ }).click();
    }
    await press('Submit sequence');
    await outcome.waitFor();
    console.log(await outcome.locator('> span').innerText());
  }
  async function sample(node, name, compare) {
    await node.waitFor();
    const { lead, other, profileHeads } = await node.evaluate(el => ({ ...el.dataset }));
    assert.deepEqual([lead, other].sort(), ['cameron', 'tuya'], name);
    assert.equal(profileHeads, [lead, other].join('|'), name + ' keeps both profile heads');
    if (process.env.JIUQUEST_MAP_SCREENSHOTS) await node.screenshot({ path: 'tmp/continuity-' + name + '.png' });
    const delta = await node.evaluate((canvas, compare) => {
      const buffer = document.createElement('canvas');
      buffer.width = 320;
      buffer.height = 180;
      const ctx = buffer.getContext('2d');
      ctx.drawImage(canvas, 0, 0, 320, 180);
      const image = ctx.getImageData(0, 0, 320, 180).data;
      const prior = window.previousPixels;
      window.previousPixels = image;
      if (!compare) return 0;
      let sum = 0;
      for (let i = 0; i < image.length; i++) sum += Math.abs(image[i] - prior[i]);
      return sum / image.length;
    }, compare);
    console.log(name, 'frame', await node.getAttribute('data-frame'), 'pixel difference', delta);
    if (compare) assert.ok(delta < 0.5, name + ' must start on the same fitted pair and camera');
  }
  async function openFilm(name, side, previous) {
    if (await outcome.getAttribute('data-finished') === 'true') await press('Final exchange');
    assert.equal(await clip.getAttribute('data-performer'), side);
    assert.equal(await clip.getAttribute('data-opening-pose'), previous);
    await sample(film, name, true);
    assert.equal(await film.getAttribute('data-frame'), '0');
    await checkClearView();
  }

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy' }).click();
  await checkClearView();
  if (mobile) {
    await press('START');
    await execute('hip-toss');
    await prepare();
    await sample(pose, 'side-control', false);
    await choose('Advance to Mount');
    assert.equal(await outcome.getAttribute('data-end-position'), 'mount-top');
    await sample(pose, 'mount', false);
    await prepare();
    await sample(pose, 'mount-held', true);
    await execute('americana-armlock');
    await openFilm('mount-finish', 'fighter', 'trap-roll-escape');
    assert.match(await outcome.innerText(), /Test wins by submission/);
  } else {
    await press('START');
    await playToMount(page, false);
    await sample(pose, 'under-mount', false);
    await execute('trap-roll-escape');
    await openFilm('reversal', 'fighter', 'trap-roll-escape');
    const video = clip.locator('video');
    await video.evaluate(async el => { el.currentTime = el.duration - 0.15; await el.play(); });
    await page.locator('.mat-window [data-ended="true"]').waitFor();
    await sample(film, 'reversal-end', false);
    await prepare();
    await sample(film, 'reversal-held', true);
    await choose('Pass to Side Control');
    assert.equal(await outcome.getAttribute('data-opponent-move'), 'elevator-sweep');
    await openFilm('rival-sweep', 'opponent', 'trap-roll-escape');
    // Skipping the film must still resolve to the final sample of the sweep.
    await prepare();
    await sample(pose, 'sweep-end', false);
    assert.equal(await outcome.getAttribute('data-end-position'), 'mount-bottom');
    await execute('trap-roll-escape', false);
    await openFilm('rival-finish', 'opponent', 'elevator-sweep');
    assert.match(await outcome.innerText(), /Rival wins by submission/);
  }
  assert.equal(await outcome.getAttribute('data-finished'), 'true');
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  await run(false);
  await run(true);
} finally {
  await browser?.close();
  await server?.close();
}
