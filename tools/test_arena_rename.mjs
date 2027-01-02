// Run node tools/test_arena_rename.mjs locally or set JIUQUEST_PREVIEW_URL to a release.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-rename', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
const toss = allMoves.find(move => move.id === 'hip-toss');
const mount = allMoves.find(move => move.id === 'side-mount-to-full-mount');
const finish = allMoves.find(move => move.id === 'straight-armlock-mount');
const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: [toss, mount, finish].includes(move) }]));
let browser;

async function run(mobile) {
  const address = new URL(target || server.resolvedUrls.local[0]);
  // On mobile the old name appears in both a technique and the rival's name.
  const initial = mobile ? 'Mount' : 'Casey';
  const middle = mobile ? 'River' : 'Morgan';
  const final = 'Alex García';
  const rival = 'Mount River';
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Never use a live account or change shared settings, even on a published release.
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (url.origin !== address.origin || /\.(mp3|m4a|wav|ogg|aac|opus|jqm|flac)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ availability, save }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    localStorage.setItem('jiuquest:announcer', 'off');
    localStorage.setItem('jiuquest:v1', JSON.stringify(save));
  }, { availability, save: {
    selectedFighterId: 'test', gusStarterApplied: true,
    fighters: [{ id: 'test', name: initial, watchedTechniques: [toss.id, finish.id],
      progress: { [toss.id]: 50, [mount.id]: 50, [finish.id]: 50 } }],
    npcs: [{ id: 'rival', name: rival, belt: 'white', stripes: 0, difficulty: 30 }],
    adminSettings: { algorithm: { npcVariance: 0 }, music: { enabled: false } },
  } });
  const press = el => mobile ? el.tap() : el.click();
  const button = name => page.getByRole('button', { name, exact: true });
  const go = name => press(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }));
  const history = page.getByRole('log', { name: 'Exchange history' }).locator('p');
  const outcome = page.locator('.arena-outcome');
  const board = page.locator('[aria-label="Match scoreboard"]');
  const intro = name => name + ' versus ' + rival + '. Fight!';
  async function execute(move) {
    await press(page.locator('.combat-moves button:enabled[data-move-id="' + move.id + '"]'));
    const cards = page.getByRole('list', { name: move.name + ' step order' }).getByRole('listitem');
    await cards.first().waitFor();
    for (const [to, step] of move.steps.entries()) {
      const from = (await cards.locator('> p').allTextContents()).indexOf(step);
      assert.ok(from >= to, step);
      for (let i = from; i > to; i--) await press(cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }));
    }
    await press(button('Submit sequence'));
    await page.locator('.arena-outcome[data-fighter-move="' + move.id + '"]').waitFor();
  }
  async function rename(before, after, finished) {
    const lines = await history.allTextContents();
    if (finished) assert.equal(lines.length, 8, 'three exchanges fill the history and displace the intro');
    else assert.ok(lines.includes(intro(before)));
    assert.match(lines[1], /\d+% vs\. Mount River · .+ \d+%\. Submitted in .+ · Speed bonus \+\d+ percentage points?\.$/);
    const details = await outcome.locator('.arena-submission dd').allTextContents();
    assert.equal(details.length, 3);
    const expected = lines.map(line => line.startsWith(before + ' ') ? after + line.slice(before.length) : line);
    await go('Profile');
    const name = page.locator('.athlete-form').getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Alex F.u-C_k 7');
    await page.locator('.athlete-form [role="alert"]').filter({ hasText: 'without profanity' }).waitFor();
    assert.equal(await name.getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('.profile-rank h1').textContent(), before);
    await name.blur();
    assert.equal(await name.inputValue(), before);
    const storedName = await page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1')).fighters.find(f => f.id === 'test').name);
    assert.equal(storedName, before);
    await name.fill(after);
    if (finished) await name.press('Enter');
    await go('Academy');
    await board.waitFor();
    assert.deepEqual(await board.locator('.fighter-card strong').allTextContents(), [after, rival]);
    assert.equal(await board.locator('.round-core > span').textContent(), finished ? 'Match over' : 'Exchange 3');
    assert.equal(await board.locator('.round-core > strong').getAttribute('aria-label'),
      after + ': ' + (finished ? 3 : 2) + ' exchanges. ' + rival + ': 0 exchanges.');
    assert.deepEqual(await history.allTextContents(), expected, 'All history lines retain their scores, moves and opponent');
    const headline = after + (finished ? ' wins by submission with ' + finish.name : ' successfully executes ' + mount.name);
    assert.equal((await outcome.locator('> span').textContent()).trim(), headline);
    const matchup = await outcome.locator('> small').first().textContent();
    assert.equal(expected[1], `${matchup} Submitted in ${details[0]} · Speed bonus ${details[1]}.`);
    assert.deepEqual(await outcome.locator('.arena-submission dd').allTextContents(), details);
    assert.equal(await page.locator('.sequence-panel').count(), 0, 'the result is shown once on the mat');
    if (finished) {
      assert.ok(await page.evaluate(phone => {
        const bottom = phone ? document.querySelector('.bottom-nav').getBoundingClientRect().top : innerHeight;
        const start = document.querySelector('.combat-actions .primary-button').getBoundingClientRect();
        return scrollY === 0 && document.documentElement.scrollHeight <= innerHeight + 1 && start.bottom <= bottom;
      }, mobile), 'the winner and rematch fit without scrolling');
      if (mobile) {
        await press(button('Match setup'));
        await page.locator('.arena-mode-options').waitFor();
        await press(button('Show result'));
      }
      assert.equal(await page.locator('.victory-name').textContent(), after);
      assert.equal(await page.locator('.arena-victory').getAttribute('data-announcement'),
        after + ' wins by submission with a straight arm lock.');
    }
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1')).fighters.find(f => f.id === 'test'));
    assert.deepEqual([saved.name, saved.progress[mount.id], saved.progress[finish.id], saved.matches, saved.wins],
      [after, 50, 50, Number(finished), Number(finished)]);
  }
  await page.goto(address.href, { waitUntil: 'domcontentloaded' });
  await go('Academy');
  await press(button('START'));
  assert.equal(await history.first().textContent(), intro(initial));
  await execute(toss);
  await press(button('Prepare Next Action'));
  await execute(mount);
  await rename(initial, middle, false);
  await press(button('Prepare Next Action'));
  await execute(finish);
  await rename(middle, final, true);
  assert.deepEqual(errors, []);
  console.log(mobile ? 'phone' : 'desktop', 'live and finished match rename passed');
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
