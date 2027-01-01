// Run locally or set JIUQUEST_PREVIEW_URL to test a published build with an isolated guest.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { hasRotoEdgeAnimation } from '../src/data/rotoEdge.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-training-watch', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function run(mobile) {
  const address = new URL(target || server.resolvedUrls.local[0]);
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  const errors = [];
  const unfilmed = allMoves.find(move => move.belt === 'blue' && !hasRotoEdgeAnimation(move));
  const availability = { [unfilmed.id]: { training: true } };
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() !== 'GET' || /\.(mp3|m4a|wav|ogg|aac|jqm)$/i.test(url.pathname)) return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    return url.origin === address.origin ? route.continue() : route.abort();
  });
  await page.addInitScript(({ availability, watchedTechniques }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify({
      selectedFighterId: 'test', gusStarterApplied: true,
      fighters: [
        { id: 'test', name: 'Tester', progress: { 'hip-toss': 4, 'double-leg-takedown': 4 } },
        { id: 'other', name: 'Other', progress: { 'hip-toss': 5, 'double-leg-takedown': 7 } },
        { id: 'complete', name: 'Complete', watchedTechniques },
      ],
      adminSettings: { music: { enabled: false } },
    }));
  }, { availability, watchedTechniques: allMoves.filter(hasRotoEdgeAnimation).map(move => move.id) });
  const press = target => mobile ? target.tap() : target.click();
  const button = name => page.getByRole('button', { name, exact: true });
  const filter = button('Unwatched only');
  const belowFive = button('Below 5 reps');
  const count = async (control = filter) => Number.parseInt(await control.locator('.training-filter-count').textContent(), 10);
  const rows = page.locator('.move-row');
  const go = name => press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }));
  const dialog = page.getByRole('dialog', { name: 'One more step for the Arena' });
  const film = page.locator('.training-animation-card .is-study');
  const hip = allMoves.find(move => move.id === 'hip-toss');
  const shot = allMoves.find(move => move.id === 'double-leg-takedown');
  const row = move => page.locator('.move-row').filter({ has: page.getByText(move.name, { exact: true }) });
  const mark = move => row(move).getByRole('img', { name: 'Animation watched', exact: true });
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1')).fighters.find(f => f.id === 'test'));
  const screenshot = name => process.env.JIUQUEST_MAP_SCREENSHOTS && page.screenshot({
    path: 'tmp/watch-' + (mobile ? 'phone-' : 'desktop-') + name + '.png',
  });

  async function select(move) {
    await press(row(move));
    await page.locator('.technique-head').getByText(move.name, { exact: true }).waitFor({ state: 'attached' });
    await film.locator('video').waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.querySelector('.is-study video')?.readyState >= 2
      && !document.querySelector('.is-study .technique-face-loading'));
  }
  async function fifthRep(move) {
    const cards = page.getByRole('list', { name: move.name + ' step order' }).getByRole('listitem');
    for (const [to, step] of move.steps.entries()) {
      const from = (await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(from >= to, step);
      for (let i = from; i > to; i--) await press(cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }));
    }
    await press(button('Perform Technique'));
    await page.locator('.technique-head').getByText('5/50', { exact: true }).waitFor({ state: 'attached' });
  }
  async function checkArena(available) {
    await go('Arena');
    // The compact Arena hides the roster until the match starts.
    await page.locator('.combat-moves').waitFor({ state: 'attached' });
    const moves = await page.locator('.combat-moves [data-move-id]').evaluateAll(nodes => nodes.map(n => n.dataset.moveId));
    for (const move of [hip, shot]) assert.equal(moves.includes(move.id), available.includes(move), move.name);
  }

  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  await go('Training');
  if (mobile) await press(button('Browse all techniques'));
  await select(hip);
  // Leave a second of playback. Some browsers restart from zero on the last frame.
  const slider = film.getByRole('slider');
  await slider.fill(String(Math.floor(Number(await slider.getAttribute('max')) * 0.8)));
  await page.waitForFunction(() => {
    const video = document.querySelector('.is-study video');
    return !video.seeking && video.currentTime > 0.75 * video.duration;
  });
  await press(film.getByRole('button', { name: 'Play', exact: true }));
  await film.getByRole('button', { name: 'Replay', exact: true }).waitFor();
  assert.deepEqual((await saved()).watchedTechniques, []);
  assert.equal(await mark(hip).count(), 0);
  if (mobile) await press(button('Expand test'));
  await fifthRep(hip);
  await dialog.waitFor();
  assert.equal(await row(hip).locator('.training-watch-mark').count(), 0);
  assert.match(await dialog.innerText(), /Hip Toss/);
  assert.match(await dialog.innerText(), /watch the full video once in Training/i);
  await screenshot('reminder');
  if (mobile) {
    await press(button('Watch now'));
    await film.waitFor();
  } else {
    await press(dialog.getByRole('button', { name: 'Close' }));
    await checkArena([]);
    await go('Training');
    await press(button('Watch to unlock'));
  }
  await dialog.waitFor({ state: 'detached' });
  await page.getByText('Arena unlocked', { exact: true }).waitFor();
  assert.deepEqual((await saved()).watchedTechniques, [hip.id]);
  await mark(hip).waitFor();
  await screenshot('unlocked');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await checkArena([hip]);

  // A complete viewing before five reps counts without a second viewing.
  await go('Training');
  if (mobile) await press(button('Browse all techniques'));
  await mark(hip).waitFor();
  assert.equal(await mark(shot).count(), 0);
  await row(shot).getByRole('img', { name: 'Animation not watched', exact: true }).waitFor();
  await row(shot).scrollIntoViewIfNeeded();
  await screenshot('list');
  assert.equal(await filter.getAttribute('aria-pressed'), 'false');
  await row(unfilmed).waitFor();
  const remaining = await rows.getByRole('img', { name: 'Animation not watched', exact: true }).count();
  await press(filter);
  assert.equal(await filter.getAttribute('aria-pressed'), 'true');
  assert.equal(await count(), remaining);
  assert.equal(await rows.count(), remaining);
  assert.equal(await row(hip).count(), 0);
  assert.equal(await row(unfilmed).count(), 0);
  const standing = page.locator('.technique-group').filter({ has: row(shot) });
  assert.equal(Number(await standing.locator('h2 small').textContent()), await standing.locator('.move-row').count());
  await row(shot).scrollIntoViewIfNeeded();
  await screenshot('filtered');
  await press(button('Purple Belt'));
  const purple = allMoves.filter(move => move.belt === 'purple' && hasRotoEdgeAnimation(move));
  assert.equal(await count(), purple.length);
  assert.equal(await rows.count(), purple.length);
  await press(button('Blue Belt'));
  assert.equal(await filter.getAttribute('aria-pressed'), 'true');
  assert.equal(await count(), remaining);
  assert.equal(await row(hip).count(), 0);
  await select(shot);
  await press(film.getByRole('button', { name: 'Play', exact: true }));
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('jiuquest:v1')).fighters
    .find(f => f.id === 'test').watchedTechniques.includes(id), shot.id);
  // Finishing playback removes only the list entry. The lesson stays open to practice.
  await row(shot).waitFor({ state: 'detached' });
  assert.equal(await count(), remaining - 1);
  assert.equal(await rows.count(), remaining - 1);
  await page.locator('.technique-head').getByText(shot.name, { exact: true }).waitFor();
  await press(filter);
  assert.equal(await filter.getAttribute('aria-pressed'), 'false');
  await mark(hip).waitFor();
  await mark(shot).waitFor();
  assert.equal(await row(shot).locator('.rep-count').innerText(), '4/5');
  await checkArena([hip]);
  await go('Training');
  // Four reps still qualify after watching. A drill without a film also counts.
  if (mobile) await press(button('Browse all techniques'));
  await mark(shot).waitFor();
  const total = await rows.count();
  assert.equal(await belowFive.getAttribute('aria-pressed'), 'false');
  await press(belowFive);
  assert.equal(await belowFive.getAttribute('aria-pressed'), 'true');
  assert.equal(await count(belowFive), total - 1);
  assert.equal(await rows.count(), total - 1);
  assert.equal(await row(hip).count(), 0);
  assert.equal(await row(unfilmed).locator('.rep-count').innerText(), '0/5');
  await mark(shot).waitFor();
  await row(shot).scrollIntoViewIfNeeded();
  await screenshot('below-five');
  if (mobile) await press(button('Close technique list'));
  await fifthRep(shot);
  await row(shot).waitFor({ state: 'detached' });
  assert.equal(await count(belowFive), total - 2);
  assert.equal(await rows.count(), total - 2);
  await page.locator('.technique-head').getByText(shot.name, { exact: true }).waitFor();
  assert.equal(await dialog.count(), 0);
  await page.getByText('Arena unlocked', { exact: true }).waitFor();
  const roster = page.getByLabel('Active fighter', { exact: true });
  await roster.selectOption('other');
  await row(hip).waitFor();
  assert.equal(await page.locator('.move-row .training-watch-mark').count(), 0);
  // This fighter has two unwatched techniques at or above five reps.
  if (mobile) await press(button('Browse all techniques'));
  await press(filter);
  const unwatched = await rows.count();
  await press(belowFive);
  assert.equal(await count(), unwatched);
  assert.equal(await count(belowFive), total - 2);
  assert.equal(await rows.count(), unwatched - 2);
  for (const move of [hip, shot, unfilmed]) assert.equal(await row(move).count(), 0);
  await screenshot('combined');
  await roster.selectOption('complete');
  if (mobile) await press(button('Browse all techniques'));
  await mark(hip).waitFor();
  await press(filter);
  assert.equal(await count(), 0);
  assert.equal(await rows.count(), 0);
  assert.equal(await page.locator('.technique-group').count(), 0);
  await screenshot('empty');
  await press(belowFive);
  assert.equal(await rows.count(), 0);
  await press(button('Show all techniques'));
  assert.equal(await filter.getAttribute('aria-pressed'), 'false');
  assert.equal(await belowFive.getAttribute('aria-pressed'), 'false');
  assert.equal(await rows.count(), total);
  await mark(hip).waitFor();
  await roster.selectOption('test');
  await mark(hip).waitFor();
  await mark(shot).waitFor();
  await checkArena([hip, shot]);
  assert.deepEqual(errors, []);
  console.log(mobile ? 'phone' : 'desktop', 'Training playback, seek, reminder, unlocks, watch marks, rep and video filters, reload and fighter switch passed');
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
