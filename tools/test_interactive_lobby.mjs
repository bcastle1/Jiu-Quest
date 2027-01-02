import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { defaultLeaderboardWeights as weights, tournamentPoints } from '../src/leaderboardWeights.js';
import { formatWinRate } from '../src/matchRecord.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const unreal = process.argv.includes('--unreal');
const screenshots = process.argv.includes('--screenshots');
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-interactive-lobby', esbuild: { jsx: 'automatic' },
  define: { 'import.meta.env.VITE_PLAYER_ACCOUNTS': JSON.stringify('true') },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false }, logLevel: 'error',
});
const fighter = { id: 'lobby-test', name: 'Casey', look: 'unreal', athleteFace: 'cameron',
  athleteFacialHair: 'stubble', giTop: '#112a58', giPants: '#151922', emblem: 'phoenix' };
const progress = { fighters: [fighter], selectedFighterId: fighter.id, gusStarterApplied: true };

function standings() {
  const points = tournamentPoints(weights);
  // Each fixture also has three Academy wins and two losses.
  const academy = 5 * weights.match + 3 * (weights.win + weights.traditional) + 2 * weights.lossTraditional;
  return [
    ['Falcon', 12, 3], ['Lynx', 10, 4], ['Heron', 8, 3], ['Fox', 7, 2],
    ['Crane', 5, 5], ['Puma', 3, 4], ['Kite', 2, 1],
  ].map(([alias, tournament, lossTournament], index) => {
    const wins = tournament + 3, matches = wins + lossTournament + 2;
    return { place: index + 1, character: 'Demo ' + alias, name: null, belt: 'white', stripes: 0, wins, matches,
      score: academy + tournament * points.win + lossTournament * points.loss,
      counts: { win: wins, match: matches, traditional: 3, lossTraditional: 2, tournament, lossTournament } };
  });
}

// Exercise the real registration controls in an isolated browser context.
// No account actions or tournament writes reach the server.
async function intercept(context, origin, signedIn) {
  const operations = [];
  const leaders = standings();
  let seat = null, joined = false;
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === '/api/players') {
      const { action, operation, fighterId, version, seat: requested } = request.postDataJSON();
      const respond = json => route.fulfill({ json });
      if (action === 'session') return respond({ version: 0, progress, user: {
        id: 'lobby-fixture', username: fighter.name, visibility: 'username',
      } });
      if (action === 'leaderboard') return respond({ leaders, weights, roster: [], self: null });
      if (action === 'tournament') {
        if (operation !== 'status') operations.push(operation === 'join' ? { operation, seat: requested } : { operation, fighterId });
        if (operation === 'enter') seat = 'test-seat';
        if (operation === 'join') joined = true;
        const lobby = seat ? [{ seat, fighterId: fighter.id, character: fighter.name, status: 'waiting' }] : [];
        if (seat && !joined) lobby.push({ seat: 'opponent-seat', character: 'Robin', status: 'open',
          belt: 'blue', stripes: 1, wins: 2, losses: 1, score: 1840 });
        return respond({ now: Date.now(), seat, lobby, match: null });
      }
      if (action === 'presence') return respond({ players: [], guests: 0 });
      if (action === 'save') return respond({ version: version + 1 });
      return respond({ ok: true, enabled: true });
    }
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { availability: {}, version: 1 } });
    if (url.origin !== origin || /\.(mp3|m4a|aac|wav|opus|ogg|flac|jqm)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await context.addInitScript(({ progress, signedIn }) => {
    if (window !== window.top) return;
    localStorage.setItem('jiuquest:v1', JSON.stringify({ ...progress, adminSettings: { music: { enabled: false } } }));
    localStorage.setItem('jiuquest:announcer', 'off');
    if (signedIn) sessionStorage.setItem('jiuquest:session:v1', 'in-memory-lobby-fixture');
  }, { progress, signedIn });
  return { operations, leaders };
}

const center = async element => {
  const box = await element.boundingBox();
  assert.ok(box?.width && box.height);
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
};

async function check(browser, mobile) {
  const url = new URL(target || server.resolvedUrls.local[0]);
  url.hash = 'tournament';
  const checkScores = !mobile && (!target || ['jiuquest.com', 'www.jiuquest.com'].includes(url.hostname));
  const signedIn = checkScores && !unreal;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: unreal ? 'allow' : 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(20000);
  page.setDefaultNavigationTimeout(120000);
  const { operations, leaders } = await intercept(page.context(), url.origin, signedIn);
  const dialog = page.locator('dialog[aria-label="Interactive tournament lobby"]');
  const world = dialog.locator('.lobby-world');
  const button = (name, scope = dialog) => scope.getByRole('button', { name, exact: true });
  const press = el => mobile ? el.tap() : el.click();
  const touch = mobile && await page.context().newCDPSession(page);
  const finger = (type, point) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  const snapshot = async name => {
    if (!screenshots) return;
    await mkdir('tmp', { recursive: true });
    await page.screenshot({ path: 'tmp/lobby-' + (mobile ? 'mobile' : unreal ? 'unreal' : 'desktop') + '-' + name + '.png' });
  };
  const value = async key => {
    const result = parseFloat(await world.getAttribute('data-' + key));
    assert.ok(Number.isFinite(result), key);
    return result;
  };
  // Wait on observed movement rather than frame counts or wall-clock sleeps.
  async function move(key, axis, distance, touchLabel) {
    const before = await value(axis);
    if (mobile) await finger('touchStart', await center(button(touchLabel)));
    else await page.keyboard.down(key);
    try {
      await page.waitForFunction(([axis, before, distance]) => {
        const now = Number(document.querySelector('.lobby-world').dataset[axis]);
        return (now - before) * Math.sign(distance) >= Math.abs(distance);
      }, [axis, before, distance], { timeout: 50000 });
    } finally {
      if (mobile) await finger('touchEnd');
      else await page.keyboard.up(key);
    }
  }
  async function checkLeaderboard() {
    const wall = dialog.locator('button.hall-wall');
    const ranks = dialog.locator('.hall-ranks');
    const score = () => leaders[0].score.toLocaleString('en-US');
    async function checkOrder(panel, limit) {
      await panel.getByText(score(), { exact: true }).waitFor();
      const rows = await panel.locator('.hall-rankline[data-place]').evaluateAll(lines =>
        lines.map(line => Array.from(line.children, cell => cell.textContent)));
      assert.deepEqual(rows, leaders.slice(0, limit).map(({ character, place, counts, score }) => [
        String(place), character, 'White Belt', '3–2 60%', counts.tournament + '–' + counts.lossTournament + ' ' +
          formatWinRate({ wins: counts.tournament, losses: counts.lossTournament }),
        score.toLocaleString('en-US'),
      ]));
    }
    await press(button('View leaderboard'));
    await page.waitForFunction(() => {
      const { x, z, yaw } = document.querySelector('.lobby-world').dataset;
      return Math.abs(Number(yaw) - Math.atan2(838 - x, z)) < .003;
    });
    await checkOrder(wall, 5);
    await snapshot('board');
    await press(wall);
    await checkOrder(ranks, 7);
    await snapshot('standings');

    // Change only the simulated server. An open board must pick up the win
    // without another click or a page reload.
    const first = leaders[0];
    first.score += tournamentPoints(weights).win;
    first.wins++;
    first.matches++;
    first.counts.match++;
    first.counts.win++;
    first.counts.tournament++;
    await ranks.getByText(score(), { exact: true }).waitFor({ timeout: 12500 });
    await press(button('Close leaderboard'));
    await ranks.waitFor({ state: 'hidden' });
    await checkOrder(wall, 5);
    await press(button('Face registration'));
    await page.waitForFunction(() => Math.abs(Number(document.querySelector('.lobby-world').dataset.yaw)) < .005);
  }
  try {
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    if (signedIn) await button('Enter lobby', page).and(page.locator(':enabled')).waitFor();
    const enter = button('Interactive lobby', page);
    await press(enter);
    await dialog.waitFor();
    if (unreal) {
      await press(dialog.getByRole('button', { name: /Launch Unreal 5\.9.*\d+ MB/ }));
      await page.waitForURL(url => url.pathname === '/lobby/', { waitUntil: 'domcontentloaded' });
      assert.ok(await page.evaluate(() => crossOriginIsolated), 'Unreal requires an isolated lobby page');
    }
    const engine = unreal ? 'unreal' : 'webgl';
    await dialog.locator(`.lobby-world[data-ready="true"][data-engine="${engine}"]`).waitFor({ timeout: unreal ? 180000 : 60000 });
    assert.equal(await dialog.locator('.hall-identity bdi').innerText(), fighter.name);
    const canvas = unreal ? world.frameLocator('iframe').locator('body[data-cover="lifted"] canvas') : world.locator('canvas');
    await canvas.waitFor({ timeout: 60000 });
    // Unreal can request its first mesh before the browser has presented it.
    if (screenshots) await canvas.evaluate(async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    });
    await snapshot('arrival');
    assert.deepEqual(operations, [], 'walking into the room must not register the fighter');
    if (checkScores) await checkLeaderboard();
    const laptop = button('Join match at laptop').and(dialog.locator('.hall-terminal'));
    assert.equal(await laptop.isVisible(), false, 'cannot use the laptop across the room');
    await move('w', 'z', -36, 'Move forward');
    await move('Space', 'y', 10, 'Jump');
    await page.waitForFunction(() => Number(document.querySelector('.lobby-world').dataset.y) === 0);
    await move('w', 'z', -485 - (await value('z')), 'Move forward');
    assert.ok(await value('z') >= -486, 'solid registration desk');
    const shortcut = dialog.locator('.hall-register[data-near="true"]');
    const desk = dialog.locator('.lobby-desk');
    await shortcut.waitFor();
    await laptop.waitFor();
    await snapshot('laptop');
    await press(laptop);
    await desk.waitFor();
    await snapshot('desk');
    assert.deepEqual(operations, [], 'opening registration must not enter a match');
    if (signedIn) {
      await press(button('Enter lobby', desk));
      await button('Open match', desk).waitFor();
      await desk.getByText('1,840 skill points').waitFor();
      const join = button('Join match with Robin', desk);
      await press(join);
      await join.waitFor({ state: 'hidden' });
      assert.deepEqual(operations, [
        { operation: 'enter', fighterId: fighter.id },
        { operation: 'join', seat: 'opponent-seat' },
      ]);
    } else await button('Log in', desk).waitFor();
    await press(button('Close registration'));
    await desk.waitFor({ state: 'hidden' });
    if (mobile) await press(shortcut);
    else await page.keyboard.press('e');
    await desk.waitFor();
    await press(button('Close registration'));
    await desk.waitFor({ state: 'hidden' });
    if (!mobile) {
      await move('s', 'z', 35);
      await move('a', 'x', -42);
      await move('d', 'x', 42);
    }
    const yaw = await value('yaw');
    const midpoint = await center(world);
    const x = Math.round(midpoint.x * .5), y = Math.round(midpoint.y * .7);
    if (mobile) {
      await finger('touchStart', { x, y });
      await finger('touchMove', { x: x + 85, y });
      await finger('touchEnd');
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 115, y, { steps: 6 });
      await page.mouse.up();
    }
    await page.waitForFunction(before => Math.abs(Number(document.querySelector('.lobby-world').dataset.yaw) - before) > .08, yaw);
    const initialX = await value('x');
    if (mobile) await move('w', 'x', Math.sign(Math.sin(await value('yaw'))) * 12, 'Move forward');
    else await move('s', 'x', -Math.sign(Math.sin(await value('yaw'))) * 12);
    assert.ok(Math.abs(await value('x') - initialX) >= 10, 'movement follows camera heading');
    await press(button('Back to tournament'));
    await dialog.waitFor({ state: 'hidden' });
    await enter.waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS', url.origin, engine, page.viewportSize().width, mobile ? 'touch movement' : 'WASD',
      'jump, laptop,', checkScores ? 'live standings,' : '', signedIn ? 'enter and join,' : 'guest prompt,',
      'desk shortcut, camera-relative travel, return to Tournament');
  } catch (error) {
    await snapshot('failure');
    console.error(errors, await world.evaluateAll(nodes => nodes.map(node => ({ ...node.dataset }))));
    throw error;
  } finally {
    await page.close();
  }
}

let browser;
try {
  await server?.listen();
  browser = await chromium.launch({
    channel: unreal ? 'msedge' : process.env.JIUQUEST_BROWSER_CHANNEL,
    args: ['--mute-audio', unreal ? '--enable-gpu' : '--enable-unsafe-swiftshader'],
  });
  await check(browser, false);
  if (!unreal) await check(browser, true);
} finally {
  await browser?.close();
  await server?.close();
}
