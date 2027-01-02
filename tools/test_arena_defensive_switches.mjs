// Run with node tools/test_arena_defensive_switches.mjs. Only the local app
// and its assets are reachable. Both devices use a fresh guest save.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { getArenaPositionLabel, getArenaSnapshot } from '../src/arena/outcome.js';
import { beltColors, promotionPaths } from '../src/data/curriculum.js';
import { playToMount } from './arena_mount.mjs';

const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-switches', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function openArena(mobile, progress, earnedBelt = 'white') {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    return request.method() === 'GET' && new URL(request.url()).origin === origin
      ? route.continue() : route.abort();
  });
  await page.addInitScript(({ progress, earnedBelt }) => {
    // No reps are assigned to position changes. Every legal reply has low resistance.
    localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', fighters: [{ id: 'test', name: 'Test', progress, watchedTechniques: Object.keys(progress), earnedBelt }],
      selectedOpponentId: 'rival', npcs: [{ id: 'rival', name: 'Rival', difficulty: 1, belt: 'purple', stripes: 3 }],
      adminSettings: { algorithm: { npcVariance: 0 } },
    }));
  }, { progress, earnedBelt });
  await page.goto(origin + '/?engine=snapshot', { waitUntil: 'domcontentloaded' });
  const press = target => mobile ? target.tap() : target.click();
  const button = name => page.getByRole('button', { name, exact: true });
  const move = id => page.locator('.combat-moves button[data-move-id="' + id + '"]');
  const outcome = page.locator('.arena-outcome');
  async function capture(label) {
    if (!process.env.JIUQUEST_MAP_SCREENSHOTS) return;
    const dismiss = button('Dismiss notification');
    if (await dismiss.isVisible()) await press(dismiss);
    const choices = page.locator('.combat-moves');
    await choices.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await choices.screenshot({
      path: 'tmp/arena-switches-' + (mobile ? 'mobile-' : 'desktop-') + label + '.png',
    });
  }
  const record = () => page.evaluate(() => {
    const { fighters } = JSON.parse(localStorage.getItem('jiuquest:v1'));
    const { matches, wins, losses, progress } = fighters.find(person => person.id === 'test');
    return { matches, wins, losses, progress };
  });
  async function verifyPosition(position) {
    assert.deepEqual(await page.locator('.arena-roles dd').allTextContents(),
      [getArenaPositionLabel(position), getArenaPositionLabel(position, 'opponent')]);
    const picker = page.getByRole('radiogroup', { name: 'Starting stance' });
    if (position === 'standing') {
      await page.locator('.mat-window .unreal-clip-stage[data-kind="stance"]').waitFor();
      assert.ok(await picker.isVisible(), 'standing restores the stance picker');
      assert.equal(await page.locator('.mat-window [data-move="match_greeting"]').count(), 0);
      return;
    }
    assert.equal(await picker.count(), 0, 'no standing controls in ' + position);
    const stage = page.locator('.mat-window .grappling-snapshot-stage');
    const snapshot = getArenaSnapshot(position);
    await page.locator('.mat-window .grappling-snapshot-stage[data-ready="ready"]').waitFor();
    assert.equal(await stage.getAttribute('data-position'), snapshot.key);
    assert.equal(await stage.getAttribute('data-top-side'), snapshot.topSide ?? 'neutral');
    assert.equal(await stage.getAttribute('data-control-side'), snapshot.controlSide ?? 'neutral');
  }
  async function play(id, from, to) {
    const action = move(id);
    assert.ok(await action.isEnabled(), id + ' available from ' + from);
    assert.ok((await action.textContent()).includes(getArenaPositionLabel(to)), id + ' previews the destination');
    await press(action);
    await button('Prepare Next Action').waitFor();
    assert.equal(await page.locator('.order-stack, [role="timer"]').count(), 0);
    assert.equal(await outcome.getAttribute('data-fighter-move'), id);
    assert.equal(await outcome.getAttribute('data-start-position'), from);
    assert.equal(await outcome.getAttribute('data-end-position'), to);
    assert.equal(await outcome.getAttribute('data-finished'), null);
    await verifyPosition(to);
    await press(button('Prepare Next Action'));
    await verifyPosition(to);
    assert.ok(await page.locator('.combat-moves button:enabled').count(), 'follow-up available from ' + to);
  }

  await press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy', exact: true }));
  return { page, press, button, move, record, capture, verifyPosition, play, errors };
}

// Independently sample the two visible wraps and each possible stripe slot.
// A belt end hidden behind an arm or knee has no visible stripe samples.
const samples = {
  'standing': [[[308,426], [428,519], [436,530], [444,541], [452,551]], [[1163,469], [1097,588], [1096,603], [1094,619], [1092,634]]],
  'kneeling': [[[302,617], [441,715], [449,727], [456,739], [464,750]], [[1152,663], [1034,765], [1026,778], [1018,792], [1010,805]]],
  'guard-top': [[[512,590], [591,659], [593,666], [595,673], [597,681]], [[673,840]]],
  'half-guard-top': [[[581,341], [593,480], [590,484], [587,489], [584,494]], [[941,785]]],
  'side-top': [[[620,343]], [[709,531], [815,560], [820,570], [825,579], [830,589]]],
  'mount-top': [[[680,543], [919,612], [925,622], [931,632], [936,643]], [[555,780]]],
  'back-control': [[[260,578]], [[617,621], [705,666], [711,678], [716,690], [721,702]]],
  'turtle-top': [[[477,340], [545,540], [541,549], [538,558], [534,567]], [[1069,523]]],
  'seated-guard': [[[769,269], [732,293], [732,295], [732,298], [732,301]], [[394,486], [474,463], [479,464], [483,466], [487,468]]],
};

async function verifyReferenceBelts(panels, playerLeads, visible, player = ['white', 0]) {
  await panels.waitFor();
  const view = await panels.getAttribute('data-position');
  assert.equal(await panels.getAttribute('data-lead'), playerLeads ? 'fighter' : 'opponent');
  const actual = await panels.evaluate((canvas, points) => {
    const photo = canvas.parentElement.querySelector('img');
    const original = document.createElement('canvas');
    original.width = canvas.width;
    original.height = canvas.height;
    const source = original.getContext('2d');
    source.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const shown = canvas.getContext('2d');
    const rgb = (ctx, [x,y]) => [...ctx.getImageData(x,y,1,1).data].slice(0,3);
    return points.map(([wrap,...slots]) => ({
      original: rgb(source, wrap),
      belt: rgb(shown, wrap),
      tape: slots.map(slot => rgb(shown, slot)[1] / rgb(source, slot)[1]),
    }));
  }, samples[view]);
  for (const [i, { original, belt, tape }] of actual.entries()) {
    const [rank, stripes] = (i === 0) === playerLeads ? player : ['purple', 3];
    const pigment = beltColors[rank].slice(1).match(/../g).map(byte => parseInt(byte, 16));
    assert.ok(belt.every((c, j) => Math.abs(c - original[j] * pigment[j] / 255) < 3), view + ' ' + rank + ' wrap');
    assert.equal(tape.length, visible[i] ? 4 : 0, view);
    assert.deepEqual(tape.map(g => g > .55), tape.map((_, n) => n < stripes), view + ' ' + rank + ' tape');
  }
}

async function checkLabBelts(mobile) {
  const progress = Object.fromEntries([...promotionPaths.blue, ...promotionPaths.purple].map(id => [id, 5]));
  const { page, press, errors } = await openArena(mobile, progress, 'blue');
  await press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Lab', exact: true }));
  const scene = page.locator('.position-lab-scene');
  const panels = scene.locator('.reference-belt-panels');
  const roles = page.locator('.position-lab-role button');
  const options = page.locator('.position-lab-option');
  assert.equal(await options.count(), 8);
  for (const option of await options.all()) {
    await press(option);
    const view = await scene.getAttribute('data-view');
    const neutral = ['standing', 'kneeling'].includes(view);
    const otherOnly = ['side-top', 'back-control'].includes(view);
    const visible = [!otherOnly, neutral || otherOnly];
    await verifyReferenceBelts(panels, true, visible, ['blue', 4]);
    if (!neutral) {
      await press(roles.last());
      await verifyReferenceBelts(panels, false, visible, ['blue', 4]);
      await press(roles.first());
    }
  }
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkGroundSwitches(mobile) {
  const { page, press, button, move, record, capture, verifyPosition, play, errors } = await openArena(mobile, {
    'americana-armlock': 5, 'triangle-choke': 5, 'kimura-guard': 5, 'hip-toss': 5,
  });
  await press(button('START'));
  await playToMount(page, true);
  await verifyPosition('mount-top');
  const before = await record();
  await capture('mount');
  assert.equal(await move('arena-half-bottom').count(), 0);
  assert.equal(await move('arena-half-top').count(), 0);
  await play('arena-pull-guard', 'mount-top', 'guard-bottom');
  assert.ok(await move('kimura-guard').isEnabled());
  assert.equal(await button('Train Kimura Armlock').count(), 0);
  await capture('guard');
  assert.equal(await move('arena-stand-up').count(), 0, 'closed guard is not seated guard');
  assert.equal(await move('arena-break-guard').count(), 0, 'the guard holder cannot break their own guard');
  assert.equal(await move('arena-half-top').count(), 0);
  await play('arena-half-bottom', 'guard-bottom', 'half-guard-bottom');
  await play('arena-recover', 'half-guard-bottom', 'guard-bottom');
  assert.ok(await move('triangle-choke').isEnabled(), 'the guard submission is available again');

  page.once('dialog', dialog => dialog.accept());
  await press(button('Restart match'));
  await verifyPosition('standing');
  await playToMount(page, true);
  await verifyPosition('mount-top');
  await play('arena-slide-side', 'mount-top', 'side-top');
  assert.ok(await move('kimura-guard').isEnabled());
  await play('arena-yield-guard', 'side-top', 'guard-top');
  assert.ok(await move('kimura-guard').isEnabled());
  assert.ok(await move('arena-pass').isEnabled());
  assert.equal(await move('arena-half-bottom').count(), 0);
  await play('arena-half-top', 'guard-top', 'half-guard-top');
  await play('arena-pass', 'half-guard-top', 'side-top');
  await play('arena-mount', 'side-top', 'mount-top');
  await play('arena-yield-guard', 'mount-top', 'guard-top');
  await play('arena-pass', 'guard-top', 'side-top');
  await play('arena-pull-guard', 'side-top', 'guard-bottom');
  assert.deepEqual(await record(), before, 'no match or training credit for position changes');
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkStandingOverGuard(mobile) {
  const { page, press, button, move, record, capture, verifyPosition, play, errors } = await openArena(mobile, {
    'hip-toss': 5,
  });
  await press(button('START'));
  await play('arena-sit-guard', 'standing', 'open-guard-bottom');
  await play('arena-sweep', 'open-guard-bottom', 'guard-top');
  await page.evaluate(() => { window.savedRandom = Math.random; Math.random = () => 0.25; });
  try {
    await play('arena-break-guard', 'guard-top', 'open-guard-top');
  } finally {
    await page.evaluate(() => { Math.random = window.savedRandom; delete window.savedRandom; });
  }
  await verifyPosition('open-guard-top');
  assert.ok(await page.locator('.mat-window img[src$="/seated-guard.webp"]').evaluate(img => img.naturalWidth > 0));
  const panels = page.locator('.mat-window .reference-belt-panels');
  assert.deepEqual(await panels.evaluate(c => [c.width,c.height]), [1220,686]);
  await verifyReferenceBelts(panels, true, [true, true]);
  const before = await record();
  assert.equal(await move('arena-stand-up').count(), 0);
  assert.equal(await move('arena-sit-guard').count(), 0);
  assert.equal(await move('arena-pass').locator('span').textContent(), 'Pass Guard to Side Mount');
  assert.equal(await move('arena-yield-guard').locator('span').textContent(), 'Enter Their Guard');
  await capture('over-guard');
  assert.equal(await move('arena-break-guard').count(), 0);
  await play('arena-yield-guard', 'open-guard-top', 'guard-top');
  assert.equal(await move('kimura-guard').count(), 0);
  await press(button('Train Kimura Armlock'));
  await page.getByRole('heading', { name: 'Kimura Armlock (Shoulder Lock)', exact: true }).waitFor();
  await press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy', exact: true }));
  await verifyPosition('guard-top');
  assert.equal(await panels.count(), 0, 'seated guard marks leave with the reference picture');
  assert.ok(await move('arena-half-top').isEnabled());
  const guardBreak = move('arena-break-guard');
  assert.equal(await guardBreak.locator('span').textContent(), 'Break Guard and Stand Up');
  assert.match(await guardBreak.locator('.arena-cue').textContent(), /50% chance/);
  await capture('break-guard');
  // Make this local test exercise the successful half of the roll every run.
  await page.evaluate(() => { window.savedRandom = Math.random; Math.random = () => 0.25; });
  try {
    await play('arena-break-guard', 'guard-top', 'open-guard-top');
  } finally {
    await page.evaluate(() => { Math.random = window.savedRandom; delete window.savedRandom; });
  }
  assert.match(await page.locator('.arena-outcome').innerText(), /50% chance · Succeeded/);
  assert.equal(await guardBreak.count(), 0);
  assert.ok(await move('arena-yield-guard').isEnabled());
  assert.ok(await move('arena-pass').isEnabled());
  await verifyPosition('open-guard-top');
  await play('arena-pass', 'open-guard-top', 'side-top');
  assert.ok(await move('arena-mount').isEnabled());
  assert.deepEqual(await record(), before);
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkSeatedGuard(mobile) {
  const { page, press, button, move, record, capture, play, errors } = await openArena(mobile, {
    'double-leg-takedown': 5, 'hook-sweep': 5, 'double-ankle-sweep': 5,
  });
  await press(button('START'));
  const before = await record();
  assert.ok(await move('double-leg-takedown').isEnabled());
  assert.ok(await move('hook-sweep').isDisabled(), 'Hook Sweep cannot start from standing');
  assert.ok(await move('double-ankle-sweep').isDisabled());
  await capture('standing');
  await play('arena-sit-guard', 'standing', 'open-guard-bottom');
  assert.ok(await page.locator('.mat-window img[src$="/seated-guard.webp"]').evaluate(img => img.naturalWidth > 0));
  await verifyReferenceBelts(page.locator('.mat-window .reference-belt-panels'), false, [true, true]);
  assert.equal(await move('arena-sit-guard').count(), 0);
  assert.ok(await move('double-leg-takedown').isDisabled());
  assert.ok(await move('double-ankle-sweep').isEnabled());
  assert.ok(await move('hook-sweep').isEnabled());
  await capture('seated');
  const stand = move('arena-stand-up');
  assert.equal(await stand.locator('span').textContent(), 'Stand Back Up');
  const warning = stand.locator('.arena-cue');
  assert.ok(await warning.isVisible());
  assert.match(await warning.textContent(), /takedown|take you down|taken down/i);
  await play('arena-stand-up', 'open-guard-bottom', 'standing');
  assert.equal(await stand.count(), 0);
  const boxer = page.getByRole('radio', { name: 'Boxer Shell' });
  await press(boxer);
  assert.ok(await boxer.isChecked());
  await page.locator('.mat-window canvas[data-ready="true"][data-player-stance="boxing"]').waitFor();
  assert.ok(await move('double-leg-takedown').isEnabled());
  assert.ok(await move('hook-sweep').isDisabled());
  await play('arena-sit-guard', 'standing', 'open-guard-bottom');
  assert.ok(await stand.isEnabled());
  await press(move('hook-sweep'));
  const order = page.getByRole('list', { name: /hook sweep.*step order/i });
  await order.waitFor();
  assert.equal(await order.getByRole('listitem').count(), 4);
  assert.ok(await button('Execute Technique').isEnabled());
  assert.deepEqual(await record(), before, 'sitting, standing and selecting a sweep grant no credit');
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  await server.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  for (const mobile of [false, true]) {
    await checkLabBelts(mobile);
    await checkGroundSwitches(mobile);
    await checkSeatedGuard(mobile);
    await checkStandingOverGuard(mobile);
    console.log('Lab belts, Academy defensive switches, both roles in seated guard, standing back up and Hook Sweep passed on ' + (mobile ? 'touch emulation.' : 'desktop.'));
  }
} finally {
  await browser?.close();
  await server.close();
}
