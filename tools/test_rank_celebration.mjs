// Run with node tools/test_rank_celebration.mjs or set JIUQUEST_PREVIEW_URL to a release.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves, promotionPaths } from '../src/data/curriculum.js';

const address = process.env.JIUQUEST_PREVIEW_URL;
const artifacts = process.env.JIUQUEST_BROWSER_ARTIFACTS;
const server = address ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-rank-celebration', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const move = allMoves.find(item => item.id === 'hip-toss');
const fighter = { id: 'test', name: 'Alex', look: 'unreal', athleteFace: 'dean', giTop: '#b61f2b', giPants: '#b61f2b' };
let browser;

// Complete the opening phrase asynchronously. Hold the award open until the
// app cancels it, without using a device voice or generating any audio.
function installTestVoice() {
  const calls = window.promotionCalls = [];
  const voice = { name: 'Test voice', default: true, localService: true, lang: 'en-US' };
  let current;
  class TestUtterance extends EventTarget {
    constructor(text) { super(); this.text = text; }
  }
  class TestSpeech extends EventTarget {
    getVoices() { return [voice]; }
    get speaking() { return Boolean(current); }
    speak(utterance) {
      if (current) calls.push(['overlap', current.text, utterance.text]);
      calls.push(['speak', utterance.text, utterance.pitch, utterance.rate]);
      current = utterance;
      utterance.onstart?.();
      if (utterance.text === 'Congratulations!') {
        setTimeout(() => {
          if (current !== utterance) return;
          current = null;
          calls.push(['end', utterance.text]);
          utterance.onend?.();
        }, 0);
      }
    }
    cancel() {
      if (current) calls.push(['cancel', current.text]);
      current = null;
    }
  }
  Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: TestUtterance });
  Object.defineProperty(window, 'speechSynthesis', { value: new TestSpeech() });
}

// The red gi makes the rendered belt easy to identify. Blue and purple both
// have a strong blue channel, but purple has more red than green.
function beltPixels(canvas) {
  const sample = document.createElement('canvas');
  sample.width = 160;
  sample.height = 200;
  const ctx = sample.getContext('2d');
  ctx.drawImage(canvas, 0, 0, sample.width, sample.height);
  const data = ctx.getImageData(0, 0, sample.width, sample.height).data;
  let opaque = 0, blue = 0, purple = 0, brown = 0, black = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue;
    opaque++;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (b > 90 && b > 1.5 * g && g > r) blue++;
    if (b > 90 && b > 1.2 * r && r > 1.3 * g) purple++;
    if (r > 1.2 * g && g > 1.2 * b) brown++;
    if (Math.max(r, g, b) < 40) black++;
  }
  return { opaque, blue, purple, brown, black };
}

async function run(mobile, stripes, { learnedOmoplata = false, futureBelts = false } = {}) {
  const belt = stripes === 0;
  const reduced = mobile && belt;
  const startMuted = stripes === 3;
  const label = futureBelts ? 'future-blue' :
    (mobile ? 'phone' : 'desktop') + (learnedOmoplata ? '-double-blue' : belt ? '-belt' : '-stripe');
  const rank = belt ? 'Blue Belt, 0 stripes' : `White Belt, ${stripes} stripe${stripes === 1 ? '' : 's'}`;
  const award = belt ? 'your Blue Belt' : stripes === 1 ? 'your first stripe' : 'another stripe';
  const call = `Congratulations! You’ve earned ${award}!`;
  const threshold = Math.ceil(promotionPaths.blue.length * (belt ? 1 : stripes / 4));
  const learned = promotionPaths.blue.filter(id => id !== move.id).slice(0, threshold - 1);
  const progress = { ...Object.fromEntries(learned.map(id => [id, 5])), [move.id]: 4 };
  if (learnedOmoplata) progress['purple-omoplata'] = 7;
  // Identical practice on the two preview moves must stop at Purple while
  // there are no released lessons, and reach Black once both paths exist.
  const previews = { brown: 'brown-pressure-pass', black: 'black-leg-drag' };
  if (!address && learnedOmoplata) {
    for (const id of Object.values(previews)) progress[id] = 5;
  }
  const origin = address || 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
    reducedMotion: reduced ? 'reduce' : 'no-preference',
  });
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // One disposable guest save per scenario, with no writes or account requests to the live service.
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability: {} } });
    if (url.origin !== new URL(origin).origin || /\.(mp3|wav|ogg|m4a|jqm|flac|opus|aac|oga)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(installTestVoice);
  await page.addInitScript(save => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify(save));
  }, { selectedFighterId: fighter.id, gusStarterApplied: true, fighters: [{ ...fighter, progress }],
    adminSettings: { music: { enabled: false } } });
  if (startMuted) await page.addInitScript(() => localStorage.setItem('jiuquest:announcer', 'off'));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const press = button => mobile ? button.tap() : button.click();
  const dialog = page.locator('[role="dialog"].rank-celebration');
  const controls = name => dialog.getByRole('button', { name, exact: true });
  const cast = dialog.locator('.victory-cast canvas[data-ready="true"]');
  const held = dialog.locator('.arena-victory[data-state="held"]');
  const playing = dialog.locator('.arena-victory[data-state="playing"]');
  const announcer = controls('Promotion announcer');
  const expectedCalls = [];
  async function checkVoice(...changes) {
    for (const [action, title] of changes) {
      const awardText = title.replace(/^Congratulations! /, '');
      if (action === 'speak') {
        expectedCalls.push(['speak', 'Congratulations!', 1.16, 1.14], ['end', 'Congratulations!'],
          ['speak', awardText, 1.08, 1.06]);
      } else expectedCalls.push(['cancel', awardText]);
    }
    if (changes.length) await page.waitForFunction(count => window.promotionCalls.length >= count,
      expectedCalls.length, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.promotionCalls), expectedCalls,
      'The intro finishes before the award, with the expected pitch and rate and no overlapping speech');
    assert.equal(await dialog.locator('audio[src], audio source[src]').count(), 0, 'No recorded promotion audio');
  }
  const perform = page.getByRole('button', { name: 'Perform Technique', exact: true });
  const reps = count => page.locator('.technique-head').getByText(count + '/50', { exact: true }).waitFor();
  const savedProgress = () => page.evaluate(id => JSON.parse(localStorage.getItem('jiuquest:v1'))
    .fighters.find(item => item.id === id).progress, fighter.id);
  async function cleanRep(count) {
    const cards = page.getByRole('list', { name: move.name + ' step order' }).getByRole('listitem');
    for (const [target, step] of move.steps.entries()) {
      const from = (await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(from >= target, step);
      for (let i = from; i > target; i--) await press(cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }));
    }
    await press(perform);
    await reps(count);
  }

  await press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Training', exact: true }));
  await press(page.locator('.move-row').filter({ has: page.getByText(move.name, { exact: true }) }));
  await reps(4);
  assert.equal(await dialog.count(), 0);
  if (futureBelts) {
    assert.ok(server, 'Only simulate future paths in the disposable local Vite page');
    // The fixture affects this page's ES module only. It never modifies a
    // curriculum file or adds a lesson to the player's saved roster.
    await page.evaluate(async paths => {
      const { promotionPaths } = await import('/src/data/curriculum.js');
      for (const [belt, id] of Object.entries(paths)) promotionPaths[belt] = [id];
    }, previews);
  }
  const afterFifth = { ...await savedProgress(), [move.id]: 5 };
  await cleanRep(5);
  await dialog.waitFor();
  assert.equal(await dialog.locator('h2').textContent(), call);
  assert.equal(await announcer.getAttribute('aria-pressed'), String(!startMuted));
  assert.ok(await controls('Continue').evaluate(el => document.activeElement === el));
  assert.equal(await dialog.locator('.belt-rank[role="img"]').getAttribute('aria-label'), rank);
  assert.equal(await dialog.locator('.belt-rank-bar b').count(), stripes);
  assert.ok((await dialog.textContent()).includes(fighter.name));
  await controls('Close').waitFor();
  if (!reduced) await playing.waitFor();
  await held.waitFor();
  assert.equal(await dialog.locator('.victory-scene').getAttribute('data-motion'), String(!reduced));
  if (reduced || startMuted) await checkVoice();
  else await checkVoice(['speak', call]);
  if (startMuted) {
    await press(announcer);
    assert.equal(await page.evaluate(() => localStorage.getItem('jiuquest:announcer')), 'on');
    await checkVoice(['speak', call]);
  }
  assert.equal(await cast.getAttribute('data-lead'), fighter.athleteFace);
  const pixels = await cast.evaluate(beltPixels);
  assert.ok(pixels.opaque > 500, 'The fighter is visible');
  assert.equal(pixels.blue > 50, belt, label + ' blue pixels: ' + pixels.blue);
  assert.deepEqual(await savedProgress(), afterFifth, 'Showing the promotion preserves all earned reps');
  assert.ok(await dialog.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }), 'The promotion fits the viewport');
  if (artifacts) await page.screenshot({ path: resolve(artifacts, 'rank-' + label + '.png') });
  console.log(label, rank, pixels);
  const finalRank = learnedOmoplata ? 'Purple Belt, 0 stripes' : rank;
  let lastCall = call;
  if (learnedOmoplata) {
    // Each dismissal advances one belt, while the saved progress stays put.
    assert.ok(pixels.blue > pixels.purple, 'The first celebration shows the blue belt');
    const remaining = futureBelts ? ['Purple', 'Brown', 'Black'] : ['Purple'];
    assert.equal(await page.locator('.active-rank').getAttribute('title'), remaining.at(-1) + ' Belt');
    let previous = pixels;
    for (const name of remaining) {
      const nextRank = name + ' Belt, 0 stripes';
      const nextCall = 'Congratulations! You’ve earned your ' + name + ' Belt!';
      await press(controls(mobile ? 'Continue' : 'Close'));
      await dialog.getByRole('img', { name: nextRank, exact: true }).waitFor();
      assert.equal(await dialog.locator('h2').textContent(), nextCall);
      if (!reduced) await playing.waitFor();
      await held.waitFor();
      if (reduced) await checkVoice();
      else await checkVoice(['cancel', lastCall], ['speak', nextCall]);
      lastCall = nextCall;
      assert.equal(await cast.getAttribute('data-lead'), fighter.athleteFace);
      const next = await cast.evaluate(beltPixels);
      const color = name.toLowerCase();
      // The held pose, gi and skin are identical. Count newly colored pixels
      // to exclude hair and skin that already resembled the belt.
      assert.ok(next[color] > previous[color] + 50, 'The fighter now wears the ' + color + ' belt');
      previous = next;
      assert.deepEqual(await savedProgress(), afterFifth, 'Advancing to ' + name + ' does not change the save');
      const nextLabel = label.replace(/blue$/, color);
      if (artifacts) await page.screenshot({ path: resolve(artifacts, 'rank-' + nextLabel + '.png') });
      console.log(nextLabel, nextRank, next);
    }
    if (mobile) await page.keyboard.press('Escape');
    else await press(controls('Continue'));
  } else if (!mobile) {
    if (startMuted) {
      await press(announcer);
      assert.equal(await announcer.getAttribute('aria-pressed'), 'false');
      assert.equal(await page.evaluate(() => localStorage.getItem('jiuquest:announcer')), 'off');
      await checkVoice(['cancel', call]);
    }
    await press(controls('Replay celebration'));
    await playing.waitFor();
    await held.waitFor();
    if (startMuted) await checkVoice();
    else await checkVoice(['cancel', call], ['speak', call]);
    await reps(5);
    await press(controls('Continue'));
  } else if (belt) {
    // With reduced motion, only an explicit replay starts the animation and voice.
    await press(controls('Replay celebration'));
    await playing.waitFor();
    await checkVoice(['speak', call]);
    await page.keyboard.press('Escape');
  } else await press(controls('Close'));
  await dialog.waitFor({ state: 'detached' });
  if (expectedCalls.at(-1)?.[0] === 'speak') await checkVoice(['cancel', lastCall]);
  else await checkVoice();
  await page.waitForFunction(() => document.activeElement?.textContent.includes('Perform Technique'));
  if (!learnedOmoplata) {
    await cleanRep(6);
    assert.equal(await dialog.count(), 0, 'Further reps do not repeat a promotion');
    await checkVoice();
  }
  // Reload discards any simulated paths. With the original empty Brown and
  // Black paths, the same saved practice should still stop at Purple.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.rank-card .belt-rank').waitFor();
  assert.equal(await page.locator('.rank-card .belt-rank').getAttribute('aria-label'), finalRank);
  if (learnedOmoplata) assert.deepEqual(await savedProgress(), afterFifth);
  assert.equal(await dialog.count(), 0, 'Reloading a saved rank does not replay the celebration');
  assert.deepEqual(await page.evaluate(() => window.promotionCalls), []);
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  await run(false, 0);
  await run(false, 3);
  await run(true, 0);
  await run(true, 1);
  await run(false, 0, { learnedOmoplata: true });
  await run(true, 0, { learnedOmoplata: true });
  if (!address) await run(false, 0, { learnedOmoplata: true, futureBelts: true });
} finally {
  await browser?.close();
  await server?.close();
}
