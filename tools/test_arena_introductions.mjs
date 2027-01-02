// Exercise match starts in isolated saves. Play the real intro MP3s, with
// browser output muted and no remote settings, music or account writes.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { loadState } from '../src/storage.js';
import { chooseOpponent, opponentChooser, selectedOpponentId } from './arena_opponent.mjs';

const address = process.env.JIUQUEST_PREVIEW_URL;
const server = address ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-introductions', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;
const moves = ['hip-toss', 'trap-roll-escape', 'straight-armlock-mount'];
const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: moves.includes(move.id) }]));
const ryu = '/assets/arena/intro/gus-vs-ryu-tanaka.mp3';
const luana = '/assets/arena/intro/gus-vs-luana-rocha.mp3';

async function run(mobile) {
  const origin = address || 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (url.origin !== new URL(origin).origin) return route.abort();
    if (/^\/assets\/arena\/(?:intro|(?:moves|positions)\/[\w-]+|defenses(?:\/[\w-]+)?)\/[\w-]+\.mp3$/.test(url.pathname)) return route.continue();
    if (/\.(?:mp3|wav|ogg|m4a|jqm|flac|opus|aac|oga)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  const save = loadState();
  // This fixture blocks the soundtrack so only the announcer plays.
  save.adminSettings = { ...save.adminSettings, music: { ...save.adminSettings.music, enabled: false } };
  save.fighters.find(f => f.id === save.selectedFighterId).watchedTechniques = moves;
  for (const fighter of save.fighters) fighter.startPose = 'kneeling';
  await page.addInitScript(({ save, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify(save));
    // Detached Audio objects don't bubble events to the document. Keep a
    // reference to each start without replacing the browser's media clock.
    window.introductions = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (this instanceof HTMLAudioElement && this.src) {
        const path = new URL(this.src).pathname;
        if (path.startsWith('/assets/arena/intro/')) window.introductions.push({ path, audio: this });
      }
      return play.apply(this, args);
    };
  }, { save, availability });

  const click = button => mobile ? button.tap() : button.click();
  const button = name => page.getByRole('button', { name, exact: true });
  const press = name => click(button(name));
  const go = name => click(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }));
  const inView = async selectors => {
    assert.ok(await page.evaluate(() => !window.scrollY && document.documentElement.scrollHeight <= innerHeight + 1),
      'the Academy stays on one screen');
    const outside = await page.evaluate(({ selectors, mobile }) => {
      const bottom = mobile ? document.querySelector('.bottom-nav').getBoundingClientRect().top : innerHeight;
      return selectors.filter(selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return !box.width || !box.height || box.top < 0 || box.bottom > bottom + 1 || box.left < 0 || box.right > innerWidth;
      });
    }, { selectors, mobile });
    assert.deepEqual(outside, [], 'the active Academy controls fit above navigation');
  };
  const checkSequence = async () => {
    await page.locator('.sequence-actions').waitFor();
    const controls = ['.arena-top', '.sequence-panel .order-stack', '.sequence-actions button', '.sequence-actions [role="timer"]'];
    await inView(controls);
    if (mobile) {
      const order = page.locator('.sequence-panel .order-stack');
      const before = await order.boundingBox();
      const steps = await order.locator('p').allTextContents();
      await press('Expand sequence');
      assert.ok((await order.boundingBox()).height > before.height);
      await inView(controls);
      await press('Show match');
      assert.deepEqual(await order.locator('p').allTextContents(), steps);
    }
  };
  const plays = () => page.evaluate(() => window.introductions.map(call => call.path));
  const confirmMatchAction = async (name, accept) => {
    let prompt;
    page.once('dialog', dialog => {
      prompt = dialog.type();
      return accept ? dialog.accept() : dialog.dismiss();
    });
    await press(name);
    assert.equal(prompt, 'confirm');
  };
  const restart = accept => confirmMatchAction('Restart match', accept);
  async function checkIntro(...expected) {
    assert.deepEqual(await plays(), expected, 'Start the correct introduction once on the initiating press');
    const name = expected.at(-1) === ryu ? 'Ryu Tanaka' : 'Luana Rocha';
    const history = page.getByRole('log', { name: 'Exchange history' });
    assert.equal(await history.getByText('Gus versus ' + name + '. Fight!', { exact: true }).count(), 1);
    await page.waitForFunction(() => {
      const { audio } = window.introductions.at(-1);
      return audio.ended || Boolean(audio.error);
    }, null, { timeout: 20000 });
    const result = await page.evaluate(() => {
      const { audio } = window.introductions.at(-1);
      return { duration: audio.duration, played: audio.played.length ? audio.played.end(0) : 0,
        audible: !audio.muted && audio.volume > 0, ended: audio.ended, error: audio.error?.message };
    });
    assert.ok(result.ended && result.audible && result.duration > 0 && result.played > 0, JSON.stringify(result));
    assert.deepEqual(await plays(), expected);
    console.log(mobile ? 'phone' : 'desktop', expected.at(-1), result.duration, 'seconds');
  }

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await go('Academy');
  await button('START').waitFor();
  assert.equal(await page.locator('.combat-actions').getByRole('button').count(), 1);
  assert.equal(await page.locator('.combat-actions').getByRole('combobox').count(), 1);
  const opponentLabel = page.locator('.combat-actions label');
  assert.equal(await opponentLabel.innerText(), 'OPPONENT');
  assert.ok(await opponentLabel.evaluate(label => {
    const text = label.getBoundingClientRect();
    const field = label.control.getBoundingClientRect();
    return text.height > 0 && text.bottom <= field.top && Math.abs(text.left - field.left) < 1;
  }), 'The opponent label sits above the dropdown');
  assert.equal(await page.locator('.sequence-panel, .combat-log, .arena-history').count(), 0);
  assert.equal(await page.getByText('Your next move', { exact: true }).count(), 0);
  const checkStanding = async () => assert.deepEqual(
    await page.locator('.arena-roles dd').allTextContents(), ['Standing', 'Standing']);
  const heading = page.locator('.arena-page-heading');
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await heading.evaluate(node => document.documentElement.scrollWidth <= innerWidth
    && [...node.querySelectorAll('button')].every(button => {
      const box = button.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && button.scrollWidth <= button.clientWidth;
    })), 'Match controls fit on screen');
  if (process.env.JIUQUEST_MAP_SCREENSHOTS) {
    await heading.screenshot({ path: 'tmp/intro-heading-' + (mobile ? 'phone' : 'desktop') + '.png' });
  }
  await inView(['.arena-top', '.mat-window', '.arena-mode-options', '#arena-opponent', '.combat-actions .primary-button']);
  assert.equal(await opponentChooser(page).getAttribute('id'), 'arena-opponent');
  assert.equal(await selectedOpponentId(page), 'npc-ryu');
  assert.deepEqual(await plays(), [], 'Visiting the Academy does not start a match');
  if (mobile) {
    await go('Overview');
    await press('Open Academy');
    await checkStanding();
    await checkIntro(ryu);
    await press('Match announcer');
    assert.equal(await button('Match announcer').getAttribute('aria-pressed'), 'false');
    await restart(true);
    await checkStanding();
    assert.deepEqual(await plays(), [ryu], 'Muted restart stays silent');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.combat-moves button:enabled').first().waitFor();
    await checkStanding();
    assert.equal(await button('START').count(), 0, 'the phone returns to the running match');
    assert.equal(await button('Match announcer').getAttribute('aria-pressed'), 'false');
    assert.deepEqual(await plays(), [], 'Mute persists after reload');
    await inView(['.arena-top', '.combat-group button:enabled']);
    await press('Match setup');
    await inView(['.arena-top', '.arena-mode-options', '.arena-win-preview']);
    await press('Show moves');
    assert.equal(await button('Exchange history').count(), 0);
    assert.equal(await page.locator('.sequence-panel').count(), 0);
    await click(page.locator('.combat-moves button[data-move-id="hip-toss"]'));
    await checkSequence();
  } else {
    await press('START');
    await checkStanding();
    await checkIntro(ryu);
    await restart(false);
    assert.deepEqual(await plays(), [ryu], 'Cancelling a restart keeps the current match');
    await restart(true);
    await checkIntro(ryu, ryu);
    const toss = page.locator('.combat-moves button:enabled').filter({ has: page.getByText('Hip Toss', { exact: true }) });
    await click(toss);
    await checkSequence();
    await press('Submit sequence');
    await page.locator('.arena-outcome[data-fighter-move="hip-toss"]').waitFor();
    await inView(['.arena-outcome', '.combat-actions .primary-button']);
    await press('Prepare Next Action');
    await go('Overview');
    await press('Open Academy');
    await page.locator('.round-core').getByText('Exchange 2', { exact: true }).waitFor();
    assert.deepEqual(await plays(), [ryu, ryu], 'Exchanges and resuming a match never repeat its introduction');

    await page.reload({ waitUntil: 'domcontentloaded' });
    const exchange = page.locator('.round-core').getByText('Exchange 2', { exact: true });
    await exchange.waitFor();
    assert.deepEqual(await plays(), [], 'Reload resumes without replaying the introduction');
    await confirmMatchAction('End match', false);
    assert.ok(await exchange.isVisible(), 'Cancelling End match keeps the current exchange');
    await confirmMatchAction('End match', true);
    await button('START').waitFor();
    await chooseOpponent(page, 'npc-luana');
    assert.deepEqual(await plays(), [], 'Selecting the next opponent is not a match start');
    await press('START');
    await checkIntro(luana);
  }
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
