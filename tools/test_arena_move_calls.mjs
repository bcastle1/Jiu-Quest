// Verify the real sequence of Arena calls in isolated saves. The browser
// output is muted. Media playback, match scoring and timers run normally.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { allMoves } from '../src/data/curriculum.js';
import { loadState } from '../src/storage.js';

const address = process.env.JIUQUEST_PREVIEW_URL;
const server = address ? null : await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-arena-move-calls', esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'lucide-react', 'three'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error',
});
let browser;

async function run(mobile) {
  const origin = address || 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: 'no-preference', isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(45000);

  const ids = mobile ? ['hip-toss', 'americana-armlock'] : ['trap-roll-escape', 'elevator-sweep', 'americana-armlock'];
  const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: ids.includes(move.id) }]));
  const save = loadState();
  save.selectedFighterId = 'fighter-gus';
  save.selectedOpponentId = 'npc-ryu';
  save.fighters.find(f => f.id === 'fighter-gus').progress['americana-armlock'] = 50;
  save.npcs = save.npcs.map(npc => ({ ...npc, difficulty: mobile ? 42 : 55 }));
  // On the phone the reversed Americana scores 50, enough to win the
  // exchange but below the tap threshold. The correct sequence finishes.
  save.adminSettings = { algorithm: { npcVariance: 0 }, categoryWeights: mobile ? { submission: 0.5 } : {} };

  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (url.origin !== new URL(origin).origin) return route.abort();
    if (/^\/assets\/arena\/(?:intro|moves|calls)\/[\w/-]+\.mp3$/.test(url.pathname)) return route.continue();
    if (/\.(?:mp3|wav|ogg|m4a|jqm|flac|opus|aac|oga)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ save, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    localStorage.setItem('jiuquest:v1', JSON.stringify(save));
    // Capture detached Audio objects as well as the mounted winner's voice.
    const calls = window.arenaCalls = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (this instanceof HTMLAudioElement && this.src) {
        const path = new URL(this.src).pathname;
        if (path.startsWith('/assets/arena/')) {
          const previous = calls.at(-1);
          const film = document.querySelector('.mat-window [data-kind="technique"] video');
          const call = { path, audio: this, overlapping: previous && !previous.audio.paused,
            stoppedIntro: previous?.stopped, filmEnded: film?.ended === true };
          if (path.startsWith('/assets/arena/intro/')) {
            // On a slow device the intro may finish while ordering. Verify
            // explicit cleanup before the next play without slowing the media.
            const pause = this.pause.bind(this);
            this.pause = () => { call.stopped = true; pause(); };
          }
          calls.push(call);
        }
      }
      return play.apply(this, args);
    };
  }, { save, availability });

  const click = button => mobile ? button.tap() : button.click();
  const press = name => click(page.getByRole('button', { name, exact: true }));
  const menu = name => click(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }));
  const choose = name => click(page.locator('.combat-moves button:enabled').filter({ has: page.getByText(name, { exact: true }) }));
  const outcome = page.locator('.arena-outcome');
  const expected = ['/assets/arena/intro/gus-vs-ryu-tanaka.mp3'];
  const checkCalls = async () => assert.deepEqual(await page.evaluate(() => window.arenaCalls.map(call => call.path)), expected);

  async function hear(path) {
    expected.push('/assets/arena/' + path + '.mp3');
    await page.waitForFunction(count => window.arenaCalls.length >= count, expected.length, { timeout: 10000 });
    await checkCalls();
    await page.waitForFunction(() => {
      const { audio } = window.arenaCalls.at(-1);
      return audio.ended || Boolean(audio.error);
    }, null, { timeout: 20000 });
    const recording = await page.evaluate(() => {
      const { audio, ...details } = window.arenaCalls.at(-1);
      return { ...details, duration: audio.duration, played: audio.played.length ? audio.played.end(0) : 0,
        audible: !audio.muted && audio.volume > 0, ended: audio.ended, error: audio.error?.message };
    });
    assert.ok(recording.ended && recording.audible && recording.duration > 0 && recording.played > 0, JSON.stringify(recording));
    assert.equal(recording.overlapping, false, 'Previous call must stop before the next starts');
    if (expected.length === 2) assert.equal(recording.stoppedIntro, true, 'Stop the introduction before calling the move');
    if (path.startsWith('moves/')) assert.equal(recording.filmEnded, false, 'Call the move when it settles');
    await checkCalls();
    console.log(mobile ? 'phone' : 'desktop', path, recording.duration, 'seconds');
  }

  async function submit(id, reverse = false) {
    const { name, steps } = allMoves.find(move => move.id === id);
    await choose(name);
    // Gus wins Hip Toss in any order. Submit immediately while the intro plays.
    if (id !== 'hip-toss') {
      const cards = page.locator('.order-stack .order-card');
      const desired = reverse ? [...steps].reverse() : steps;
      for (const [target, step] of desired.entries()) {
        const from = (await cards.locator('> p').allTextContents()).indexOf(step);
        assert.ok(from >= target);
        for (let i = from; i > target; i--) await click(cards.nth(i).getByRole('button', { name: /^Move step \d+ up/ }));
      }
    }
    await checkCalls();
    await press('Submit sequence');
    await outcome.waitFor();
    assert.equal(await outcome.getAttribute('data-fighter-move'), id);
  }
  async function prepare() {
    await press('Prepare Next Action');
    await page.locator('.combat-moves button:enabled').first().waitFor();
    await checkCalls();
  }

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await menu('Arena');
  if (mobile) await press('Standing Start');
  else {
    await page.getByLabel('Your starting position').selectOption('mount-bottom');
    await press('Position Start');
  }
  await page.waitForFunction(() => window.arenaCalls[0]?.audio.currentTime > 0);
  await checkCalls();
  if (mobile) {
    await submit('hip-toss');
    assert.match(await outcome.innerText(), /Gus successfully executes Hip Toss/);
    await hear('moves/gus/hip-toss');
    await menu('Overview');
    await press('Open Arena');
    await outcome.waitFor();
    await checkCalls();
    await prepare();
    await choose('Advance to Mount');
    assert.equal(await outcome.getAttribute('data-fighter-move'), 'arena-mount');
    assert.match(await outcome.innerText(), /Gus successfully executes Advance to Mount/);
    await hear('moves/gus/arena-mount');
    await prepare();
    await submit('americana-armlock', true);
    assert.match(await outcome.innerText(), /Ryu Tanaka defends Americana Armlock\. No tap\./);
    await prepare();
    await submit('americana-armlock');
  } else {
    await submit('trap-roll-escape');
    assert.match(await outcome.innerText(), /Gus successfully executes Trap and Roll Escape/);
    await hear('moves/gus/trap-roll-escape');
    await prepare();
    await choose('Pass to Side Control');
    assert.equal(await outcome.getAttribute('data-fighter-move'), 'arena-pass');
    assert.equal(await outcome.getAttribute('data-opponent-move'), 'elevator-sweep');
    assert.match(await outcome.innerText(), /Ryu Tanaka successfully executes Elevator sweep/);
    await hear('moves/ryu-tanaka/elevator-sweep');
    await prepare();
    await submit('trap-roll-escape', true);
  }
  const winner = mobile ? 'Gus' : 'Ryu Tanaka';
  assert.equal(await outcome.getAttribute('data-finished'), 'true');
  assert.ok((await outcome.innerText()).includes(winner + ' wins by submission with Americana Armlock'));
  await checkCalls();
  await page.locator('.arena-victory').waitFor();
  await hear(mobile ? 'calls/gus/americana-armlock' : 'calls/ryu-tanaka/americana-armlock');
  if (mobile) {
    await press('Victory announcer');
    await press('Restart match');
    await submit('hip-toss');
    assert.match(await outcome.innerText(), /Gus successfully executes Hip Toss/);
    await press('Match announcer');
    await prepare();
  }
  await checkCalls();
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  await server?.listen();
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--mute-audio'],
    channel: process.env.JIUQUEST_BROWSER_CHANNEL, executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE });
  await run(true);
  await run(false);
} finally {
  await browser?.close();
  await server?.close();
}
