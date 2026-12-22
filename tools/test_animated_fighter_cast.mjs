// Exercise the shipped Unity WebGL player with real character assets through both Training
// and Arena. The rival's win comes from a normal exchange resolved by the game.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { defaultNpcs } from '../src/storage.js';
import { preview } from 'vite';
import { MAT, playArena, watchUnity } from './unreal_technique_checks.mjs';

const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'animated-fighter-cast');
const server = process.env.JIUQUEST_PREVIEW_URL ? null : await preview({ preview: { port: 0, host: '127.0.0.1' } });
const base = process.env.JIUQUEST_PREVIEW_URL || 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch({
  headless: true, args: ['--enable-unsafe-swiftshader'],
  ...(process.env.JIUQUEST_BROWSER_CHANNEL && { channel: process.env.JIUQUEST_BROWSER_CHANNEL }),
  ...(process.env.JIUQUEST_BROWSER_EXECUTABLE && { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE }),
});
try {
  await mkdir(artifacts, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' });
  await enableFullCurriculum(context);
  const progress = { 'double-leg-takedown': 50, 'rear-naked-choke': 50, 'triangle-choke': 50, 'trap-roll-escape': 50 };
  const fighters = ['tuya', 'omari', 'classic'].map(id => ({
    id, name: 'Cast ' + id, look: id === 'classic' ? 'classic' : 'unreal', athleteFace: id,
    matches: 1000, progress,
  }));
  await context.addInitScript(saved => {
    if (!sessionStorage.getItem('cast-test-seeded')) {
      localStorage.setItem('jiuquest:v1', JSON.stringify(saved));
      sessionStorage.setItem('cast-test-seeded', '1');
    }
    let seed = 20261113;
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }, { selectedFighterId: 'tuya', fighters });
  const page = await context.newPage();
  const paths = [], errors = [], badAssets = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname;
    if (response.ok()) paths.push(pathname);
    else if (response.status() >= 400 && /animation-cast|animated-heads|\/unity\/|\/animations\//.test(pathname)) badAssets.push([pathname, response.status()]);
  });

  async function ready(stage, id) {
    await stage.and(page.locator('[data-unity-status="ready"], [data-unity-status="error"]')).waitFor({ timeout: 110000 });
    assert.equal(await stage.getAttribute('data-unity-status'), 'ready', await stage.innerText());
    assert.equal(await stage.getAttribute('data-face'), id === 'classic' ? null : id);
    assert.ok(await stage.getByRole('slider', { name: 'Review movement' }).isEnabled());
  }
  const requested = (requests, suffix) => requests.some(url => url.endsWith(suffix));
  function assertLoaded(requests, id, role, move, fitRival = false) {
    const suffix = fitRival ? '-fitted-rival' : '';
    assert.ok(requested(requests, '/' + id + '/' + role + suffix + '/Bjj/' + move + '.glb'), 'The real player loads the ' + id + ' ' + role + ' model');
    if (id === 'classic') assert.ok(requests.every(path => !path.includes('/animated-heads/')), 'Classic keeps the native head');
    else assert.ok(requested(requests, '/animated-heads/' + id + '.glb'), 'The selected native head buffer is loaded');
    const opposite = role === 'lead' ? 'other' : 'lead';
    assert.ok(!requested(requests, '/' + id + '/' + opposite + suffix + '/Bjj/' + move + '.glb'), 'The other role is not fitted with the player head');
  }
  async function picture(stage, tag) {
    await stage.getByRole('button', { name: 'Side', exact: true }).click();
    await stage.getByRole('slider', { name: 'Review movement' }).fill('200');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const canvas = stage.locator('.unity-canvas-host canvas');
    const png = await canvas.screenshot({ path: resolve(artifacts, tag + '.png') });
    return page.evaluate(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const ctx = new OffscreenCanvas(192, 108).getContext('2d');
      ctx.drawImage(img, 0, 0, 192, 108);
      // The broad central mat covers both athletes at any supported crop and
      // excludes the changing profile names in the lower corners of the viewport.
      const bytes = ctx.getImageData(32, 12, 128, 72).data;
      const gray = [];
      for (let p = 0; p < bytes.length; p += 4) gray.push(Math.round((bytes[p]+bytes[p+1]+bytes[p+2])/3));
      return gray;
    }, png.toString('base64'));
  }
  await page.goto(base + '?engine=unity');
  const savedFrames = [];
  for (const id of ['tuya', 'omari', 'classic']) {
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await page.getByRole('combobox', { name: 'Active fighter', exact: true }).selectOption(id);
    const mark = paths.length;
    await page.getByRole('button', { name: 'Training', exact: true }).click();
    const stage = page.locator('.training-animation-card .unity-stage');
    await ready(stage, id);
    console.log('Unity Training ready for ' + id);
    const requests = paths.slice(mark);
    assert.ok(requests.some(url => /^\/animations\/[a-f0-9]{16}\/Bjj\/rear_naked_choke\.glb$/.test(url)),
      id + ' uses the fitted shoulder motion');
    if (id === 'classic') {
      assert.ok(requests.every(url => !url.includes('/animation-cast/')), 'A Classic profile uses its original Unity pipeline');
      assert.ok(requested(requests, '/Bjj/rear_naked_choke.glb'), 'Unity loads the Classic clip');
      continue;
    }
    assertLoaded(requests, id, 'lead', 'rear_naked_choke');
    const pixels = await picture(stage, id + '-training');
    assert.ok(Math.max(...pixels) - Math.min(...pixels) > 40, 'Unity renders a visible athlete scene');
    savedFrames.push(pixels);
  }
  assert.ok(savedFrames[0].some((v,i) => Math.abs(v - savedFrames[1][i]) > 10), 'Two selected faces produce distinguishable pixels at the same pose');

  // Reopen a saved roster with a fitted opponent, keeping the Classic player.
  await page.evaluate(() => {
    const roster = JSON.parse(localStorage.getItem('jiuquest:v1'));
    for (const npc of roster.npcs) Object.assign(npc, { look: 'unreal', athleteFace: 'vivian' });
    localStorage.setItem('jiuquest:v1', JSON.stringify(roster));
  });
  await page.reload();
  const classicMark = paths.length;
  await page.getByRole('button', { name: 'Training', exact: true }).click();
  await ready(page.locator('.training-animation-card .unity-stage'), 'classic');
  assertLoaded(paths.slice(classicMark), 'classic', 'lead', 'rear_naked_choke', true);

  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await page.getByRole('combobox', { name: 'Active fighter', exact: true }).selectOption('tuya');
  const mark = paths.length;
  await playArena(page, {
    base, search: '?engine=unity', moveId: 'double_leg', unity: watchUnity(page), want: seen => seen.opponent >= 1, playerTries: () => false,
    onWin: async win => {
      if (win.performer !== 'opponent') return;
      const stage = page.locator(MAT + ' .unity-stage');
      await ready(stage, 'tuya');
      assertLoaded(paths.slice(mark), 'tuya', 'other', 'double_leg', true);
      await picture(stage, 'fitted-pair-receiving');
    },
  });
  await context.close();
  // A first-time visitor must get their two independently selected lower-face
  // styles on the very first Unity model request. Restricted browsers can still
  // start and operate the original scene when service workers are disabled.
  for (const serviceWorkers of ['allow','block']) {
    const fresh = await browser.newContext({serviceWorkers,reducedMotion:'reduce'});
    try {
      const player = { ...fighters[0],id:'groomed',look:'unreal',athleteFace:'original',
        athleteSkinTone:'#120805',athleteFacialHair:'moustache' };
      const rival = {...defaultNpcs[0],look:'classic',gender:'boy',classicFacialHair:'goatee'};
      await fresh.addInitScript(saved=>localStorage.setItem('jiuquest:v1',JSON.stringify(saved)),
        {selectedFighterId:player.id,fighters:[player],selectedOpponentId:rival.id,npcs:[rival]});
      const first = await fresh.newPage();
      const assets=[];
      first.on('response',response=>assets.push({path:new URL(response.url()).pathname,ok:response.ok(),worker:response.fromServiceWorker()}));
      await first.goto(base + '?engine=unity');
      await first.getByRole('button',{name:'Training',exact:true}).click();
      const stage = first.locator('.training-animation-card .unity-stage');
      try {
        await stage.and(first.locator('[data-unity-status="ready"], [data-unity-status="error"]')).waitFor({timeout:110000});
      } catch (error) {
        console.error('First Training visit', {
          serviceWorkers, stage: await stage.allTextContents(),
          assets: assets.filter(row => /\.glb$|\.unityweb$/.test(row.path)).slice(-12),
        });
        throw error;
      }
      assert.equal(await stage.getAttribute('data-unity-status'),'ready',await stage.innerText());
      const selected=assets.filter(row=>row.path.includes('~g1~'));
      if (serviceWorkers==='allow') {
        assert.ok(selected.some(row=>row.worker && row.ok && row.path.includes('~g1~moustache~goatee/')));
        for (const texture of ['/facial-hair-geometry/original/moustache.png','/facial-hair-geometry/goatee.png']) {
          assert.ok(assets.some(row=>row.ok && row.path.endsWith(texture)),texture);
        }
      } else {
        assert.equal(selected.length,0);
        assert.ok(assets.some(row=>row.ok && row.path.includes('/original/lead/Bjj/')));
      }
    } finally { await fresh.close(); }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(badAssets, []);
  console.log('Unity rendered two saved faces, a Classic player with both opponent fits, and two fitted fighters in a reversed Arena exchange.');
} finally {
  await browser.close();
  await server?.close();
}
