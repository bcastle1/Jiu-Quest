// Exercise real submissions in isolated browser saves, even against a release URL.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { defaultAdminSettings, defaultNpcs } from '../src/storage.js';
import { playToMount } from './arena_mount.mjs';

const address = process.env.JIUQUEST_PREVIEW_URL;
const server = address ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-victory', esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_ADMIN_CODE_VERIFIER': JSON.stringify('settings-fixture') },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;
const escape = allMoves.find(move => move.id === 'trap-roll-escape');
const fighter = { id: 'fighter-gus', name: 'Gus', look: 'unreal', athleteFace: 'dean', giTop: '#b61f2b', giPants: '#b61f2b' };
const opponent = { id: 'npc-ryu', name: 'Ryu Tanaka', look: 'unreal', athleteFace: 'vivian', gender: 'girl', giTop: '#1d7d68', giPants: '#1d7d68' };

async function run(mobile, playerWins, reduced = false) {
  const gusExample = !mobile && playerWins;
  const finish = allMoves.find(move => move.id === (gusExample ? 'straight-armlock-mount' : 'americana-armlock'));
  const ids = ['hip-toss', finish.id, escape.id];
  const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: ids.includes(move.id) }]));
  // A connected Academy uses published weights, including the fixed resistance
  // needed to reproduce this exact path to the victory screen.
  const { algorithm, categoryWeights } = defaultAdminSettings;
  const outcomeSettings = { algorithm: { ...algorithm, npcVariance: 0 }, categoryWeights };
  const raiseDifficulty = reduced && !playerWins;
  const rival = { ...defaultNpcs[0], ...opponent, difficulty: playerWins || raiseDifficulty ? 42 : 90 };
  let roster = { rivalVersion: 1, rivals: [rival] };
  const side = playerWins ? 'fighter' : 'opponent';
  const winner = playerWins ? fighter : opponent;
  const announcement = gusExample ? 'Gus wins by submission with a straight arm lock.'
    : winner.name + ' wins by submission with an Americana arm lock.';
  const callFile = gusExample ? '/assets/arena/calls/gus/straight-armlock-mount.mp3'
    : playerWins ? '/assets/arena/calls/gus/americana-armlock.mp3' : '/assets/arena/calls/ryu-tanaka/americana-armlock.mp3';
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
    // Give the scripted sequence time to finish even on a busy software renderer.
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: {
      version: 1, availability, arenaSeconds: { easy: 90, traditional: 75, legendary: 60 },
      outcome: outcomeSettings, ...roster,
    } });
    if (url.origin !== new URL(origin).origin) return route.abort();
    if (url.pathname === callFile || url.pathname === '/assets/arena/intro/gus-vs-ryu-tanaka.mp3') return route.continue();
    if (/\.(?:mp3|wav|ogg|m4a|jqm|flac|opus|aac|oga)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ save, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    localStorage.setItem('jiuquest:v1', JSON.stringify(save));
  }, { availability, save: {
    selectedFighterId: fighter.id, gusStarterApplied: true,
    fighters: [{ ...fighter, watchedTechniques: ids, progress: Object.fromEntries(ids.map(id => [id, 50])) }],
    npcs: [rival],
  } });

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  // Keep the scripted throw and submission ahead of the optional hold.
  await page.evaluate(() => { Math.random = () => 0.05; });
  const click = button => mobile ? button.tap() : button.click();
  const press = name => click(page.getByRole('button', { name, exact: true }));
  const picture = page.getByRole('group', { name: 'Match picture' });
  const clip = page.locator('.mat-window [data-kind="technique"]');
  const film = clip.locator('.study-cast-canvas[data-ready="true"]');
  const victory = page.locator('.arena-victory');
  const cast = victory.locator('.victory-cast > canvas[data-ready="true"]');
  const announcer = victory.getByRole('button', { name: 'Victory announcer' });
  const voice = victory.locator('audio');
  const calls = () => page.evaluate(() => window.victoryCalls);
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
  // Use the existing three loss cases to verify each mode's earned points.
  const mode = playerWins || (mobile && !reduced) ? 'easy' : reduced ? 'traditional' : 'legendary';
  const lossesByMode = { easy: 0, traditional: 0, legendary: 0 };
  const expectedRecord = playerWins ? [1, 1, 0, lossesByMode, 0] : [1, 0, 1, { ...lossesByMode, [mode]: 1 }, 7];
  const record = () => page.evaluate(id => {
    const { matches, wins, losses, lossesByMode, rivalDifficultyLost } =
      JSON.parse(localStorage.getItem('jiuquest:v1')).fighters.find(f => f.id === id);
    return [matches, wins, losses, lossesByMode, rivalDifficultyLost];
  }, fighter.id);
  await click(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Academy' }));
  if (mode !== 'easy') await click(page.getByRole('group', { name: 'Academy mode' })
    .getByRole('button', { name: new RegExp('^' + mode + ' ', 'i') }));
  const points = page.locator(playerWins ? '.arena-win-points' : '.arena-loss-points');
  const projected = playerWins ? '+47' : { easy: '+27', traditional: '+29', legendary: '+31' }[mode];
  assert.equal(await points.textContent(), raiseDifficulty ? '+24' : projected);
  await press('START');
  if (raiseDifficulty) {
    // Only the rating changes. At 42 the rival loses even against a reversed
    // Hip Toss sequence. At 90 the same rival wins and advances to mount.
    roster = { rivalVersion: 2, rivals: [{ ...rival, difficulty: 90 }] };
    await page.locator('.arena-page-heading').getByText('Difficulty 90', { exact: true }).waitFor({ timeout: 6000 });
    assert.equal(await points.textContent(), projected);
  }
  await playToMount(page, playerWins);
  if (raiseDifficulty) assert.match(await page.getByRole('log', { name: 'Exchange history' }).textContent(),
    /Ryu Tanaka · Hip Toss 100%/);
  assert.deepEqual(await record(), [0, 0, 0, lossesByMode, 0], 'Starting a match earns no loss credits');
  const move = playerWins ? finish : escape;
  await click(page.locator('.combat-moves button:enabled').filter({ has: page.getByText(move.name, { exact: true }) }));
  const cards = page.locator('.order-stack .order-card');
  for (const [target, step] of move.steps.entries()) {
    const from = (await cards.locator('> p').allTextContents()).indexOf(step);
    assert.ok(from >= target);
    for (let i = from; i > target; i--) await click(cards.nth(i).getByRole('button', { name: /^Move step \d+ up/ }));
  }

  // A perfect early escape can now earn a speed bonus and win a tie.
  // Make the loss scenario deterministic without changing the match rules.
  if (!playerWins) await click(cards.first().getByRole('button', { name: /^Move step 1 down/ }));

  // Observe the browser's video clock independently of the view toggle. A
  // timer or premature switch must not truncate the successful technique.
  await page.evaluate(() => {
    const events = window.matchEvents = [];
    // Count starts across every mount, including returns to the match result.
    window.victoryCalls = [];
    document.addEventListener('play', ({ target }) => {
      if (target.matches('.arena-victory audio')) window.victoryCalls.push(new URL(target.currentSrc || target.src).pathname);
    }, true);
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
  assert.equal(await outcome.locator('.arena-earned-points').textContent(), projected + ' leaderboard points earned');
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
  await page.evaluate(() => document.fonts.ready);
  const beltVisible = await cast.evaluate(canvas => {
    const rect = canvas.getBoundingClientRect();
    const copy = document.querySelector('.victory-copy').getBoundingClientRect();
    const mask = getComputedStyle(canvas).maskImage;
    const fadeStart = mask === 'none' ? 100 : Number(mask.match(/([\d.]+)%/)?.[1]);
    // In the held pose the belt tips reach row 769 on an 800px canvas.
    const clear = copy.right <= rect.left || copy.top >= rect.top + rect.height * .962;
    return clear && fadeStart >= 96.2;
  });
  assert.ok(await victory.evaluate((element, phone) => {
    const bottom = phone ? document.querySelector('.bottom-nav').getBoundingClientRect().top : innerHeight;
    const start = document.querySelector('.combat-actions .primary-button').getBoundingClientRect();
    return element.getBoundingClientRect().top >= 0 && start.bottom <= bottom + 1;
  }, mobile), 'the winner and next match controls fit on screen');
  assert.ok(beltVisible, 'The victory fade and text leave the stripe panel fully visible');
  if (opening) assert.ok(opening.image !== final.image, 'The celebration must animate the winner');
  const events = await page.evaluate(() => window.matchEvents);
  if (reduced) assert.ok(events.every(event => ['victory-loading', 'victory-held'].includes(event)), events.join(', '));
  else {
    const ended = events.indexOf('ended');
    assert.ok(events[0] === 'playing' && ended > 0 && ended < events.findIndex(event => event.startsWith('victory-')), events.join(', '));
  }
  assert.equal(await victory.getAttribute('data-winner'), side);
  assert.equal(await victory.getAttribute('data-announcement'), announcement);
  assert.equal(await victory.getAttribute('aria-label'), announcement);
  assert.equal(await victory.locator('.victory-name').textContent(), winner.name);
  assert.ok((await victory.locator('.victory-technique').textContent()).includes(finish.name));
  assert.equal(await cast.getAttribute('data-face'), winner.athleteFace);
  assert.equal(await voice.getAttribute('src'), callFile);
  if (reduced) assert.equal(await voice.evaluate(el => el.played.length), 0);
  else {
    // A complete name and submission can take longer than the salute.
    await page.waitForFunction(() => {
      const el = document.querySelector('.arena-victory audio');
      return el?.ended || el?.error;
    }, null, { timeout: 15000 });
    assert.ok(await voice.evaluate(el => !el.error && !el.muted && el.volume > 0 && Number.isFinite(el.duration)
      && el.duration > 0 && el.played.length > 0 && el.played.end(0) > 0), 'Expected a playable, nonempty call');
  }
  assert.deepEqual(await calls(), reduced ? [] : [callFile]);
  assert.equal(await picture.getByRole('button', { name: 'Match result' }).getAttribute('aria-pressed'), 'true');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await record(), expectedRecord);
  if (process.env.JIUQUEST_MAP_SCREENSHOTS) await victory.screenshot({ path: 'tmp/victory-' + label + '.png' });

  // Changing the next mode must not rewrite the calculation for this result.
  const nextMode = mode === 'legendary' ? 'Easy' : 'Legendary';
  if (mobile) await press('Match setup');
  const next = page.getByRole('group', { name: 'Academy mode' }).getByRole('button', { name: new RegExp('^' + nextMode + ' ') });
  await click(next);
  assert.equal(await next.getAttribute('aria-pressed'), 'true');
  if (mobile) await press('Show result');
  await click(outcome.locator('.arena-earned-points'));
  const breakdown = page.getByRole('dialog', { name: playerWins ? 'Win breakdown' : 'Loss breakdown' });
  await breakdown.waitFor();
  assert.match(await breakdown.locator('.arena-points-rival').innerText(), new RegExp(mode, 'i'));
  assert.equal(await breakdown.locator('[data-factor="rival"] .score-value').textContent(), playerWins ? '+22' : '+7');
  assert.equal(await breakdown.locator('.score-total strong').textContent(), projected + ' points');
  assert.match(await breakdown.locator('.score-total').innerText(), /Points earned/);
  if (raiseDifficulty) {
    // Keep the earned-points dialog open across a rival edit. The winner's
    // name follows the roster, while the earned amount keeps the old rating.
    const renamed = { ...rival, name: 'Kai Rivera', difficulty: 25 };
    roster = { rivalVersion: 3, rivals: [renamed] };
    await breakdown.getByText(renamed.name, { exact: true }).waitFor({ timeout: 6000 });
    assert.equal(await victory.locator('.victory-name').textContent(), renamed.name);
    assert.match(await breakdown.locator('.arena-points-rival').innerText(), /Difficulty 90/);
    assert.equal(await breakdown.locator('.score-total strong').textContent(), projected + ' points');
  }
  await press('Close points breakdown');
  await breakdown.waitFor({ state: 'detached' });
  assert.deepEqual(await record(), expectedRecord, 'Reviewing the breakdown does not update the fighter');

  // Leave voice enabled so a spurious call on review would be heard.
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
  await held.waitFor();
  assert.equal(await cast.getAttribute('data-face'), winner.athleteFace);
  assert.equal(await announcer.getAttribute('aria-pressed'), 'true');
  assert.ok(await voice.evaluate(el => el.paused && !el.played.length));
  if (!reduced) {
    await click(announcer);
    assert.equal(await announcer.getAttribute('aria-pressed'), 'false');
    await press('Replay celebration');
    await playing.waitFor();
    await held.waitFor();
    assert.ok(await voice.evaluate(el => el.paused && !el.played.length));
    await press('Final exchange');
    await press('Match result');
    await held.waitFor();
    assert.equal(await announcer.getAttribute('aria-pressed'), 'false');
  }
  if (reduced) {
    // On context loss the portrait draws the arms over the original hands.
    // Applying the winner fade here would expose those hands a second time.
    await cast.dispatchEvent('webglcontextlost');
    const arms = victory.locator('.unreal-athlete.is-ready .athlete-profile-arms');
    await arms.waitFor();
    assert.equal(await arms.evaluate(el => getComputedStyle(el).maskImage), 'none');
  }
  await press('Restart match');
  await page.locator('.combat-moves button:enabled').first().waitFor();
  for (const node of [outcome, victory, picture]) assert.equal(await node.count(), 0);
  assert.deepEqual(await calls(), reduced ? [] : [callFile]);
  assert.deepEqual(await record(), expectedRecord, 'Reviewing or restarting must not repay the match');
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
