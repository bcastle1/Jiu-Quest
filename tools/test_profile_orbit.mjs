// Exercise the Profile stage with real mouse and touch input against the built site.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { promotionPaths } from '../src/data/curriculum.js';
import { createFighter } from '../src/storage.js';

const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'profile-orbit');
const fighter = createFighter({
  id: 'orbit', athleteFace: 'isaiah', athleteSkinTone: '#d99b71', aura: 'mat gold',
  giTop: '#151922', giPants: '#151922', emblem: 'phoenix',
});
const cameron = createFighter({
  ...fighter, id: 'orbit-cameron', athleteFace: 'cameron', athleteHairStyled: true,
  athleteHair: '360-waves', athleteHairColor: 'brown', athleteFacialHair: 'stubble',
  // Half of the blue curriculum gives the white belt its two stripes.
  progress: Object.fromEntries(promotionPaths.blue.slice(0, Math.ceil(promotionPaths.blue.length / 2)).map(id => [id, 5])),
});

const waves = createFighter({
  ...fighter, id: 'waves', athleteHairStyled: true, athleteHair: '360-waves', athleteHairColor: 'brown',
  athleteFacialHair: 'short-beard',
});
const fringe = createFighter({
  ...fighter, id: 'fringe', athleteFace: 'dean', athleteHairStyled: true, athleteHair: 'fringe',
  athleteHairColor: 'grey', athleteFacialHair: 'stubble', athleteBeard: 'stubble',
});

async function drag(page, canvas, touch, left = false) {
  const { x, y, width, height } = await canvas.boundingBox();
  const from = x + width * (left ? .625 : .39), to = x + width * (left ? .375 : .65), row = y + height * .48;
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

async function pinchOpen(page, canvas) {
  const { x, y, width, height } = await canvas.boundingBox();
  const session = await page.context().newCDPSession(page);
  try {
    for (const spread of [.12, .16, .20, .24]) {
      await session.send('Input.dispatchTouchEvent', {
        type: spread === .12 ? 'touchStart' : 'touchMove',
        touchPoints: [-1, 1].map((sign, id) => ({ id, x: x + width * (.5 + sign * spread), y: y + height * .5 })),
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await session.detach();
  }
}

async function check(browser, base, mode) {
  const native = mode.startsWith('native'), touch = mode.endsWith('touch'), fallback = mode === 'fallback';
  const custom = mode === 'fringe' ? fringe : mode === 'waves-touch' ? waves : null;
  const page = await browser.newPage({
    viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    isMobile: touch, hasTouch: touch, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const frames = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname.replace(/^\/bcastle1\/Jiu-Quest\/[a-f0-9]{40}\/public\//, '/');
    if (path.startsWith('/assets/profile-orbit/') && path.endsWith('.webp')) frames.push(path);
  });
  if (fallback) await page.route('**/assets/profile-orbit/cloth/*.webp', route => route.abort(), { times: 1 });
  await page.addInitScript(({ fighter, noWebGL }) => {
    localStorage.setItem('jiuquest:v1', JSON.stringify({ adminSettings: { music: { enabled: false } }, gusStarterApplied: true, selectedFighterId: fighter.id, fighters: [fighter] }));
    if (noWebGL) {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === 'webgl2' && this.matches('.profile-orbit-canvas')) {
          return null;
        }
        return original.call(this, type, ...args);
      };
    }
  }, { fighter: native ? cameron : (custom ?? fighter), noWebGL: touch });
  await page.goto(base + '/?engine=snapshot');
  await page.getByRole('button', { name: 'Profile', exact: true }).click();
  const stage = page.locator('.profile-stage');
  const art = stage.locator('.profile-art');
  const canvas = stage.locator('canvas.profile-orbit-canvas');
  const state = (value, source = 'layers') => {
    const match = value === 'ready' ? `[data-renderer="unreal"][data-source="${source}"]` : '';
    return stage.locator(`.profile-orbit[data-state="${value}"]${match}`).waitFor({ state: 'attached' });
  };
  await stage.locator('.unreal-athlete-stage-figure.is-ready:not(.is-changing)').waitFor();
  await stage.locator('.athlete-front-appearance[data-ready="true"]').waitFor();
  await stage.locator('.unreal-athlete-floor').waitFor();
  await state('idle');
  assert.equal(await canvas.getAttribute('tabindex'), '0');
  async function unobstructed() {
    const frame = await canvas.boundingBox();
    const controls = await stage.locator('.profile-orbit-controls').boundingBox();
    assert.ok(controls.y >= frame.y + frame.height - .5, 'controls clear the hair and feet');
    assert.ok(frame.width >= .55 * frame.height, 'the widest turn leaves space outside both elbows');
  }
  await unobstructed();
  await art.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const { x, y, width, height } = await art.boundingBox();
  // Compare the fighter, excluding controls, focus rings and status text near the edges.
  const clip = { x: x + width * .32, y: y + height * .18, width: width * .36, height: height * .5 };
  const picture = name => page.screenshot({ clip, animations: 'disabled', path: resolve(artifacts, `${mode}-${name}.png`) });
  const front = await picture('front');
  assert.deepEqual(frames, [], 'the portrait loads without requesting orbit frames');
  if (!native) await drag(page, canvas, touch);
  if (native) {
    const captureStage = name => art.screenshot({ animations: 'disabled', path: resolve(artifacts, `${mode}-stage-${name}.png`) });
    await captureStage('portrait');
    const painted = (angle, pitch = 0) => stage.locator(
      `canvas.profile-orbit-canvas[data-angle="${angle}"][data-pitch="${pitch}"]`,
    ).waitFor();
    if (touch) await drag(page, canvas, true, true);
    else await stage.getByRole('button', { name: 'View fighter in 3D' }).click();
    await state('ready', 'finished');
    await painted(touch ? 90 : 35);
    await captureStage('turned');
    assert.ok(frames.length, 'the matching fighter loads Unreal frames');
    const turned = await picture('turned');
    assert.ok(!turned.equals(front), 'the rendered angle replaces the portrait');
    if (!touch) {
      for (let i = 0; i < 7; i++) await canvas.press('ArrowLeft');
      await painted(0);
      assert.ok(front.equals(await picture('orbit-front')), 'rotation through zero shows the exact original portrait');
      await stage.getByRole('button', { name: 'Zoom in' }).click();
      await stage.locator('canvas[data-angle="0"][data-zoom="1.5"]').waitFor();
      assert.ok(!front.equals(await picture('orbit-front-zoom')), 'zoom stays active at zero yaw');
      await stage.getByRole('button', { name: 'Zoom out' }).click();
      for (let i = 0; i < 7; i++) await canvas.press('ArrowRight');
      await painted(35);
      await canvas.press('ArrowRight');
      await painted(40);
      const next = await picture('keyboard');
      assert.ok(!next.equals(turned), 'one key advances one frame');
      await canvas.press('ArrowUp');
      // Elevated views use a 15 degree grid. 45 is the closest view to 40.
      await painted(45, 10);
      await captureStage('tilted');
      assert.ok(!next.equals(await picture('tilted')), 'tilting selects a different camera');
      await page.getByRole('button', { name: 'Gi Jacket: #b61f2b' }).click();
      await state('ready');
      await painted(45, 10);
      assert.ok(frames.some(path => path.includes('/cloth/10-045.')), 'the new jacket uses the captured cloth lighting');
      assert.ok(frames.some(path => path.includes('/cameron/10-045.')), 'Cameron keeps the original head when the gi changes');
      await page.getByRole('button', { name: 'Gi Jacket: #151922' }).click();
      await state('ready', 'finished');
      await art.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    } else {
      await pinchOpen(page, canvas);
      assert.ok(!turned.equals(await picture('pinch')), 'pinch zoom works in the captured view');
      assert.equal(await page.evaluate(() => visualViewport.scale), 1);
    }
    await stage.getByRole('button', { name: 'Front view', exact: true }).click();
    await state('idle');
    assert.ok(front.equals(await picture('reset')), 'Front view restores the original Cameron portrait');
  } else if (fallback) {
    await state('error');
    assert.ok(front.equals(await picture('unavailable')), 'the original portrait survives a missing studio frame');
    await stage.getByRole('button', { name: 'View fighter in 3D' }).click();
    await state('ready');
    assert.ok(!front.equals(await picture('recovered')), '3D can be retried without reloading Profile');
  } else {
    await state('ready');
    await canvas.waitFor({ state: 'visible' });
    await stage.locator('canvas[data-angle="265"]').waitFor();
    const turned = await picture('turned');
    assert.ok(!turned.equals(front), `${mode} drag turns the fighter`);
    await drag(page, canvas, touch);
    await stage.locator('canvas[data-angle="175"]').waitFor();
    const further = await picture('further');
    assert.ok(!further.equals(turned), 'a second drag changes the angle');
    if (touch) {
      await pinchOpen(page, canvas);
      assert.ok(!further.equals(await picture('pinch')), 'pinching zooms the fighter');
      assert.equal(await page.evaluate(() => visualViewport.scale), 1);
    } else {
      await canvas.press('ArrowRight');
      await stage.locator('canvas[data-angle="180"]').waitFor();
      const keyboard = await picture('keyboard');
      assert.ok(!further.equals(keyboard), 'the keyboard also turns the fighter');
      await canvas.press('ArrowUp');
      await stage.locator('canvas[data-pitch="10"]').waitFor();
      const tilted = await picture('tilted');
      assert.ok(!keyboard.equals(tilted), 'the camera tilts');
      await stage.getByRole('button', { name: 'Zoom in' }).click();
      assert.ok(!tilted.equals(await picture('zoom')), 'zoom changes the framing');
    }
    await stage.getByRole('button', { name: 'Front view', exact: true }).click();
    await state('idle');
    assert.ok(front.equals(await picture('reset')), 'Front view restores the exact portrait');
    if (!touch) {
      await stage.getByRole('button', { name: 'View fighter in 3D' }).click();
      await state('ready');
      const before = await picture('reopened');
      await page.getByRole('button', { name: 'Gi Jacket: #b61f2b' }).click();
      await state('ready');
      await art.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      assert.ok(!before.equals(await picture('red-jacket')), 'the 3D view updates while customizing');
      await canvas.press('Home');
      await state('idle');
    }
  }
  if (custom) {
    const beforeZoom = await picture('before-zoom');
    // The original layers stay visible at every straight-on magnification.
    for (let i = 0; i < 6; i++) await canvas.press('+');
    await state('ready');
    const zoomed = angle => stage.locator(
      `canvas[data-angle="${angle}"][data-pitch="0"][data-zoom="2.5"]`,
    ).waitFor();
    await zoomed(0);
    await unobstructed();
    assert.equal(await canvas.evaluate(el => getComputedStyle(el).opacity), '0');
    const portrait = art.locator('.unreal-athlete-stage-figure');
    assert.ok(Math.abs((await portrait.boundingBox()).height - height * 2.5) <= 2);
    for (let i = 0; i < 7; i++) await canvas.press('ArrowRight');
    await zoomed(35);
    assert.equal(await canvas.evaluate(el => getComputedStyle(el).opacity), '1');
    const crown = await canvas.evaluate(el => {
      const { width, height } = el;
      const { data } = el.getContext('2d').getImageData(0, 0, width, Math.round(height * .2));
      const start = data.findIndex((value, i) => i % 4 === 3 && value > 128);
      return Math.floor(start / (4 * width));
    });
    assert.ok(crown > 0, `the entire crown stays in the zoomed frame (row ${crown})`);
    for (let i = 0; i < 7; i++) await canvas.press('ArrowLeft');
    await zoomed(0);
    assert.equal(await canvas.evaluate(el => getComputedStyle(el).opacity), '0');
    await canvas.press('Home');
    await state('idle');
    assert.ok(beforeZoom.equals(await picture('after-zoom')), 'reset clears portrait magnification');
    const expected = custom === fringe
      ? ['native/dean-fringe-grey', 'beards/dean/stubble-grey']
      : ['heads/isaiah', 'styles/360-waves', 'beards/isaiah/short-beard'];
    for (const part of expected) {
      assert.ok(frames.some(path => path.includes('/profile-orbit/' + part + '/')), part);
    }
    assert.ok(!frames.some(path => path.includes('/native/isaiah/') || path.includes('/heads/isaiah-authored/')));
  } else if (!native) {
    assert.ok(frames.some(path => path.includes('/native/isaiah/')), 'the full Unreal portrait was loaded');
    assert.ok(!frames.some(path => /\/(heads|styles)\//.test(path)), 'the native portrait keeps its own hair and beard');
    assert.ok(frames.some(path => path.includes('/cloth/')), 'a different fighter gets studio clothing');
    assert.ok(!frames.some(path => path.includes('/cameron/')), 'a different fighter never requests Cameron frames');
  }
  if (mode === 'mouse') {
    // A tall tablet can have a narrower stage than a phone relative to
    // the portrait height. Look straight down the back at the widest pose.
    await page.setViewportSize({ width: 981, height: 1312 });
    await canvas.press('ArrowUp');
    await state('ready');
    await canvas.press('ArrowUp');
    await canvas.press('ArrowUp');
    for (let i = 0; i < 12; i++) await canvas.press('ArrowRight');
    await stage.locator('canvas[data-angle="180"][data-pitch="30"]').waitFor();
    await unobstructed();
    const clear = await canvas.evaluate(el => {
      const { width, height } = el;
      const ctx = el.getContext('2d');
      // Test the silhouette above the start of the mat.
      const edge = Math.ceil(.01 * width);
      return [0, width - edge].every(x => ctx.getImageData(x, 0, edge, Math.floor(.36 * height))
        .data.every((value, i) => i % 4 !== 3 || value < 128));
    });
    assert.ok(clear, 'no elbow at the edge of the rear camera');
  }
  assert.deepEqual(errors, []);
  await page.close();
}

const server = process.env.JIUQUEST_PREVIEW_URL ? null : await preview({ preview: { port: 0, host: '127.0.0.1' } });
const base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch({
    headless: true, args: ['--enable-unsafe-swiftshader'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE,
  });
  for (const mode of ['mouse', 'touch', 'fallback', 'native', 'native-touch', 'fringe', 'waves-touch']) await check(browser, base, mode);
  console.log('Profile orbit passed custom hair, beards, studio wardrobe, mouse, keyboard, touch without WebGL, portrait reset and missing-frame retry checks.');
} finally {
  await browser?.close();
  await server?.close();
}
