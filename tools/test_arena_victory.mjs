// Exercise real submissions in isolated browser saves, even against a release URL.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';

const address = process.env.JIUQUEST_PREVIEW_URL;
const server = address ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-victory', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;
const finish = allMoves.find(move => move.id === 'americana-armlock');
const escape = allMoves.find(move => move.id === 'trap-roll-escape');
const ids = [finish.id, escape.id];
const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: ids.includes(move.id) }]));
const fighter = { id: 'test', name: 'Morgan', look: 'unreal', athleteFace: 'dean', giTop: '#b61f2b', giPants: '#b61f2b' };
const opponent = { id: 'rival', name: 'Avery', look: 'unreal', athleteFace: 'vivian', gender: 'girl', giTop: '#1d7d68', giPants: '#1d7d68' };

async function run(mobile, playerWins, reduced = false) {
  const side = playerWins ? 'fighter' : 'opponent';
  const winner = playerWins ? fighter : opponent;
  const label = [mobile ? 'phone' : 'desktop', side, reduced ? 'reduced' : 'auto'].join('-');
  const origin = address || 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: reduced ? 'reduce' : 'no-preference', isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(45000);
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (url.origin !== new URL(origin).origin) return route.abort();
    if (/^\/assets\/arena\/victory-(player|opponent)\.mp3$/.test(url.pathname)) return route.continue();
    if (/\.(?:mp3|wav|ogg|m4a|jqm)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ save, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    localStorage.setItem('jiuquest:v1', JSON.stringify(save));
  }, { availability, save: {
    selectedFighterId: fighter.id, gusStarterApplied: true,
    fighters: [{ ...fighter, progress: Object.fromEntries(ids.map(id => [id, 50])) }],
    npcs: [{ ...opponent, difficulty: playerWins ? 42 : 90 }], adminSettings: { algorithm: { npcVariance: 0 } },
  } });

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const click = button => mobile ? button.tap() : button.click();
  const press = name => click(page.getByRole('button', { name, exact: true }));
  const picture = page.getByRole('group', { name: 'Match picture' });
  const clip = page.locator('.mat-window [data-kind="technique"]');
  const film = clip.locator('.study-cast-canvas[data-ready="true"]');
  const victory = page.locator('.arena-victory');
  const cast = victory.locator('.victory-cast canvas[data-ready="true"]');
  const announcer = victory.getByRole('button', { name: 'Victory announcer' });
  const held = page.locator('.arena-victory[data-state="held"]');
  const playing = page.locator('.arena-victory[data-state="playing"]');
  const pose = () => cast.evaluate(canvas => {
    const sample = document.createElement('canvas');
    sample.width = 80;
    sample.height = 100;
    const ctx = sample.getContext('2d');
    ctx.drawImage(canvas, 0, 0, sample.width, sample.height);
    const pixels = ctx.getImageData(0, 0, sample.width, sample.height).data;
    let opaque = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 200) opaque++;
    return { opaque, image: sample.toDataURL() };
  });
  const outcome = page.locator('.arena-outcome');
  const record = () => page.evaluate(() => {
    const { matches, wins, losses } = JSON.parse(localStorage.getItem('jiuquest:v1')).fighters.find(f => f.id === 'test');
    return [matches, wins, losses];
  });
  await click(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Arena' }));
  await page.getByLabel('Your starting position').selectOption(playerWins ? 'mount-top' : 'mount-bottom');
  await press('Position Start');
  const move = playerWins ? finish : escape;
  await click(page.locator('.combat-moves button:enabled').filter({ has: page.getByText(move.name, { exact: true }) }));
  const cards = page.locator('.order-stack .order-card');
  for (const [target, step] of move.steps.entries()) {
    const from = (await cards.locator('> p').allTextContents()).indexOf(step);
    assert.ok(from >= target);
    for (let i = from; i > target; i--) await click(cards.nth(i).getByRole('button', { name: /^Move step \d+ up/ }));
  }

  // Observe the browser's video clock independently of the view toggle. A
  // timer or premature switch must not truncate the successful technique.
  await page.evaluate(() => {
    const events = window.matchEvents = [];
    for (const type of ['playing', 'ended']) document.addEventListener(type, event => {
      if (event.target.closest('.mat-window [data-kind="technique"]')) events.push(type);
    }, true);
    new MutationObserver(() => {
      const state = document.querySelector('.arena-victory')?.dataset.state;
      if (state && events.at(-1) !== 'victory-' + state) events.push('victory-' + state);
    }).observe(document.querySelector('.mat-window'), { childList: true, subtree: true, attributeFilter: ['data-state'] });
  });
  await press('Submit sequence');
  await outcome.waitFor();
  assert.equal(await outcome.getAttribute('data-finished'), 'true');
  assert.equal((await outcome.locator('> span').innerText()).trim(), winner.name + ' wins by submission with ' + finish.name);
  let opening;
  if (!reduced) {
    await film.waitFor();
    assert.equal(await clip.getAttribute('data-performer'), side);
    assert.equal(await film.getAttribute('data-lead'), winner.athleteFace);
    assert.equal(await victory.count(), 0);
    await playing.waitFor();
    opening = await pose();
  }
  await held.waitFor();
  const final = await pose();
  assert.ok(final.opaque > 100, 'The winner must be visible on the canvas');
  if (opening) assert.ok(opening.image !== final.image, 'The celebration must animate the winner');
  const events = await page.evaluate(() => window.matchEvents);
  if (reduced) assert.ok(events.every(event => ['victory-loading', 'victory-held'].includes(event)), events.join(', '));
  else {
    const ended = events.indexOf('ended');
    assert.ok(events[0] === 'playing' && ended > 0 && ended < events.findIndex(event => event.startsWith('victory-')), events.join(', '));
  }
  assert.equal(await victory.getAttribute('data-winner'), side);
  assert.equal(await victory.locator('.victory-name').textContent(), winner.name);
  assert.ok((await victory.locator('.victory-technique').textContent()).includes(finish.name));
  assert.equal(await cast.getAttribute('data-face'), winner.athleteFace);
  const voice = victory.locator('audio');
  assert.equal(await voice.getAttribute('src'), '/assets/arena/victory-' + (playerWins ? 'player' : 'opponent') + '.mp3');
  if (reduced) assert.equal(await voice.evaluate(el => el.played.length), 0);
  else assert.ok(await voice.evaluate(el => el.played.length > 0), 'Announcer should play for the winner');
  assert.equal(await picture.getByRole('button', { name: 'Match result' }).getAttribute('aria-pressed'), 'true');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await record(), playerWins ? [1, 1, 0] : [1, 0, 1]);
  if (process.env.JIUQUEST_MAP_SCREENSHOTS) await victory.screenshot({ path: 'tmp/victory-' + label + '.png' });

  if (!reduced) {
    await click(announcer);
    assert.equal(await announcer.getAttribute('aria-pressed'), 'false');
    const pausedAt = await voice.evaluate(el => el.currentTime);
    await press('Replay celebration');
    await playing.waitFor();
    await held.waitFor();
    assert.equal(await voice.evaluate(el => el.currentTime), pausedAt);
  }
  await press('Final exchange');
  await film.waitFor();
  assert.equal(await film.getAttribute('data-lead'), winner.athleteFace);
  const video = clip.locator('video');
  if (reduced) assert.ok(await video.evaluate(el => el.paused));
  else {
    // A deliberately revisited exchange stays available at the last frame.
    await video.evaluate(async el => { el.currentTime = el.duration - 0.15; await el.play(); });
    await page.locator('.mat-window [data-kind="technique"][data-ended="true"]').waitFor();
    // Remain on the last frame beyond the automatic handoff delay.
    await page.waitForTimeout(700);
  }
  assert.equal(await picture.getByRole('button', { name: 'Final exchange' }).getAttribute('aria-pressed'), 'true');
  await press('Match result');
  await cast.waitFor();
  assert.equal(await cast.getAttribute('data-face'), winner.athleteFace);
  if (!reduced) assert.equal(await announcer.getAttribute('aria-pressed'), 'false');
  await press('Restart match');
  await page.locator('.combat-moves button:enabled').first().waitFor();
  for (const node of [outcome, victory, picture]) assert.equal(await node.count(), 0);
  assert.deepEqual(await record(), playerWins ? [1, 1, 0] : [1, 0, 1]);
  assert.deepEqual(errors, []);
  console.log(label, winner.name, events.join(' → '));
  await page.close();
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  for (const mobile of [false, true]) for (const playerWins of [true, false]) await run(mobile, playerWins);
  await run(true, false, true);
} finally {
  await browser?.close();
  await server?.close();
}
