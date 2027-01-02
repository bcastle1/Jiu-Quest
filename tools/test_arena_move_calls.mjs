// Verify the real sequence of Academy calls in isolated saves. The browser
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
// Position keys are relative to Gus. The guard belongs to the athlete
// on the bottom, even when the player on top just won the exchange.
const positions = {
  'side-top': ['positions/gus-vs-ryu-tanaka/side'],
  'side-bottom': ['positions/ryu-tanaka-vs-gus/side'],
  'mount-top': ['positions/has/gus', 'positions/mount/ryu-tanaka'],
  'mount-bottom': ['positions/has/ryu-tanaka', 'positions/mount/gus'],
  'guard-top': ['positions/has/ryu-tanaka', 'positions/guard/gus'],
};

async function run(mobile, strongRival = false) {
  const origin = address || 'http://127.0.0.1:' + server.httpServer.address().port;
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: 'no-preference', isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(45000);

  const standing = mobile || strongRival;
  const ids = standing ? ['hip-toss', 'americana-armlock'] : ['hip-toss', 'trap-roll-escape', 'elevator-sweep', 'americana-armlock'];
  if (mobile) ids.push('twisting-arm-control');
  const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: ids.includes(move.id) }]));
  const save = loadState();
  save.selectedFighterId = 'fighter-gus';
  save.selectedOpponentId = 'npc-ryu';
  const gus = save.fighters.find(f => f.id === save.selectedFighterId);
  gus.watchedTechniques = ids;
  const progress = gus.progress;
  progress['americana-armlock'] = 50;
  if (!standing) progress['hip-toss'] = 5;
  if (mobile) progress['twisting-arm-control'] = 50;
  save.npcs = save.npcs.map(npc => ({ ...npc, difficulty: strongRival ? 95 : mobile ? 42 : 55 }));
  // On the phone the reversed Americana scores 50, enough to win the
  // exchange but below the tap threshold. The correct sequence finishes.
  save.adminSettings = { algorithm: { npcVariance: 0 }, categoryWeights: mobile ? { submission: 0.5 } : {} };

  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/move-availability')) return route.fulfill({ json: { version: 0, availability } });
    if (url.origin !== new URL(origin).origin) return route.abort();
    if (/^\/assets\/arena\/(?:intro|defenses|moves|positions|calls)\/[\w/-]+\.mp3$/.test(url.pathname)) return route.continue();
    if (/\.(?:mp3|wav|ogg|m4a|jqm|flac|opus|aac|oga)$/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(({ save, availability }) => {
    if (location.hostname === '127.0.0.1') window.__jqMoveAvailabilityForTests = availability;
    localStorage.setItem('jiuquest:v1', JSON.stringify(save));
    // Keep a snapshot per play, even if an ended handler immediately
    // replaces the source or starts the next preloaded part.
    const calls = window.arenaCalls = [];
    const active = new Map();
    function observe(audio) {
      const pause = audio.pause.bind(audio);
      audio.pause = () => {
        pause();
        active.get(audio).stopped = audio.paused;
      };
      audio.addEventListener('playing', () => {
        const call = active.get(audio);
        call.audible = !audio.muted && audio.volume > 0;
        if (window.interruptClip?.path === call.path) {
          const interrupt = window.interruptClip.run;
          delete window.interruptClip;
          interrupt(call);
        }
      }, true);
      audio.addEventListener('ended', () => {
        Object.assign(active.get(audio), { ended: true, duration: audio.duration,
          played: audio.played.length ? audio.played.end(0) : 0 });
      }, true);
      audio.addEventListener('error', () => { active.get(audio).error = audio.error?.message || 'media error'; }, true);
    }
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (this instanceof HTMLAudioElement && this.src) {
        const path = new URL(this.src).pathname;
        if (path.startsWith('/assets/arena/')) {
          if (!active.has(this)) observe(this);
          const film = document.querySelector('.mat-window [data-kind="technique"] video');
          const call = { path, overlapping: [...active.keys()].some(element => !element.paused),
            afterEnd: calls.at(-1)?.ended === true, filmEnded: film?.ended === true };
          active.set(this, call);
          calls.push(call);
        }
      }
      return play.apply(this, args);
    };
  }, { save, availability });

  const click = button => mobile ? button.tap() : button.click();
  const press = name => click(page.getByRole('button', { name, exact: true }));
  const menu = name => click(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }));
  async function choose(name) {
    await click(page.locator('.combat-moves button:enabled').filter({ has: page.getByText(name, { exact: true }) }));
    // A perfect sequence ties a maxed-out rival. Make the rival win this
    // exchange so the interruption checks always hear the defense call.
    if (strongRival && name === 'Hip Toss') {
      await click(page.locator('.order-card').first().getByRole('button', { name: /^Move step 1 down/ }));
    }
  }
  const outcome = page.locator('.arena-outcome');
  const asset = path => '/assets/arena/' + path + '.mp3';
  const intro = asset('intro/gus-vs-ryu-tanaka');
  const expected = [intro];
  async function checkCalls() {
    const calls = await page.evaluate(() => window.arenaCalls);
    assert.deepEqual(calls.map(call => call.path), expected);
    for (const call of calls) {
      assert.ok(!call.error && !call.overlapping, JSON.stringify(call));
    }
    return calls;
  }

  async function hear(...paths) {
    const start = expected.length;
    expected.push(...paths.map(asset));
    await page.waitForFunction(count => window.arenaCalls[count - 1]?.ended
      || window.arenaCalls.some(call => call.error), expected.length, { timeout: 30000 });
    const calls = await checkCalls();
    if (start === 1) assert.equal(calls[0].stopped, true, 'Stop the introduction before announcing the exchange');
    if (paths[0].startsWith('defenses/')) assert.equal(calls[start].filmEnded, false, 'Announce the defense when it settles');
    for (const [index, clip] of calls.slice(start).entries()) {
      assert.ok(clip.ended && clip.audible && clip.duration > 0 && clip.played > 0, JSON.stringify(clip));
      if (index) assert.ok(clip.afterEnd, 'Wait for the previous phrase to end before ' + clip.path);
    }
    console.log(mobile ? 'phone' : 'desktop', paths.join(' → '));
  }

  async function hearExchange(position, ...paths) {
    assert.equal(await outcome.getAttribute('data-end-position'), position);
    await hear(...paths, ...positions[position]);
  }

  // Act on the native playing event so a slow browser driver cannot
  // miss the target clip. Use the same buttons a player presses.
  async function interruptOn(path, action) {
    await page.evaluate(({ path, action }) => {
      window.interruptClip = { path, run(call) {
        if (action === 'mute') document.querySelector('button[aria-label="Match announcer"]').click();
        else if (action === 'leave') document.querySelector('nav[aria-label="Main"] button[aria-label="Overview"]').click();
        else {
          document.querySelector('.combat-actions button').click();
          requestAnimationFrame(() => {
            call.activeAfterPrepare = !call.stopped && !call.ended;
            const moves = [...document.querySelectorAll('.combat-moves button:enabled')];
            moves.find(move => move.querySelector('span').textContent === 'Recover Guard').click();
          });
        }
      } };
    }, { path: asset(path), action });
  }
  async function checkInterrupted(action) {
    const index = expected.length - 1;
    await page.waitForFunction(index => {
      const call = window.arenaCalls[index];
      return call?.stopped || call?.ended || call?.error;
    }, index, { timeout: 25000 });
    const interrupted = await page.evaluate(index => window.arenaCalls[index], index);
    assert.ok(interrupted.audible && interrupted.stopped && !interrupted.ended, action + ' should stop the active call');
    if (action === 'advance') assert.ok(interrupted.activeAfterPrepare, 'Preparation alone must not truncate the defense');
  }

  async function submit(id, reverse = false) {
    const { name, steps } = allMoves.find(move => move.id === id);
    await choose(name);
    // The standing order is already set by choose and the fixed draw.
    if (id !== 'hip-toss' || reverse) {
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
  // The expected calls require an active reply rather than Defend Position.
  await page.evaluate(() => { Math.random = () => 0.05; });
  await menu('Academy');
  await press('START');
  await page.waitForFunction(() => window.arenaCalls[0]?.audible);
  await checkCalls();
  if (strongRival) {
    const defense = 'defenses/ryu-tanaka-vs-gus/hip-toss';
    await submit('hip-toss');
    assert.match(await outcome.innerText(), /Ryu Tanaka successfully executes Hip Toss/);
    await hearExchange('side-bottom', defense, 'moves/ryu-tanaka/hip-toss');
    // Advancing plays another move before either side reaches four throws.
    for (const action of ['advance', 'mute', 'leave']) {
      page.once('dialog', dialog => dialog.accept());
      await press('Restart match');
      expected.push(intro);
      await choose('Hip Toss');
      await checkCalls();
      await interruptOn(defense, action);
      expected.push(asset(defense));
      await press('Submit sequence');
      await checkInterrupted(action);
      if (action === 'mute') {
        await press('Match announcer');
      } else if (action === 'leave') {
        await press('Open Academy');
        await outcome.waitFor();
      } else {
        await page.locator('.arena-outcome[data-fighter-move="arena-recover"]').waitFor();
        await hearExchange('mount-bottom', 'defenses/ryu-tanaka', 'defenses/gus/arena-recover', 'moves/ryu-tanaka/arena-mount');
      }
      await checkCalls();
      console.log('Interrupted defense with no stale counter or position on', action);
    }
    assert.deepEqual(errors, []);
    await page.close();
    return;
  }
  if (mobile) {
    await submit('hip-toss');
    assert.match(await outcome.innerText(), /Gus successfully executes Hip Toss/);
    await hearExchange('side-top', 'defenses/gus', 'defenses/ryu-tanaka/hip-toss', 'moves/gus/hip-toss');
    await menu('Overview');
    await press('Open Academy');
    await outcome.waitFor();
    await checkCalls();
    await prepare();
    await choose('Advance to Mount');
    assert.equal(await outcome.getAttribute('data-fighter-move'), 'arena-mount');
    assert.match(await outcome.innerText(), /Gus successfully executes Advance to Mount/);
    await hearExchange('mount-top', 'defenses/gus', 'defenses/ryu-tanaka/arena-recover', 'moves/gus/arena-mount');
    await prepare();
    await submit('twisting-arm-control');
    assert.equal(await outcome.getAttribute('data-start-position'), 'mount-top');
    assert.match(await outcome.innerText(), /Gus successfully executes Twisting Arm Control/);
    await hearExchange('mount-top', 'defenses/gus', 'defenses/ryu-tanaka/arena-recover', 'moves/gus/twisting-arm-control');
    await prepare();
    await submit('americana-armlock', true);
    assert.match(await outcome.innerText(), /Ryu Tanaka defends Americana Armlock\. No tap\./);
    assert.ok(await outcome.evaluate(node => node.classList.contains('is-opponent')));
    assert.equal(await page.getByRole('status', { name: 'Settled exchange' }).getAttribute('data-end-position'), 'mount-top');
    await hear('defenses/ryu-tanaka', 'defenses/gus/americana-armlock');
    await prepare();
    await submit('americana-armlock');
  } else {
    await submit('hip-toss', true);
    await hearExchange('side-bottom', 'defenses/ryu-tanaka-vs-gus/hip-toss', 'moves/ryu-tanaka/hip-toss');
    await prepare();
    await choose('Recover Guard');
    await hearExchange('mount-bottom', 'defenses/ryu-tanaka', 'defenses/gus/arena-recover', 'moves/ryu-tanaka/arena-mount');
    await prepare();
    await submit('trap-roll-escape');
    assert.match(await outcome.innerText(), /Gus successfully executes Trap and Roll Escape/);
    await hearExchange('guard-top', 'defenses/gus', 'defenses/ryu-tanaka/americana-armlock', 'moves/gus/trap-roll-escape');
    await prepare();
    await choose('Pass to Side Control');
    assert.equal(await outcome.getAttribute('data-fighter-move'), 'arena-pass');
    assert.equal(await outcome.getAttribute('data-opponent-move'), 'elevator-sweep');
    assert.match(await outcome.innerText(), /Ryu Tanaka successfully executes Elevator sweep/);
    await hearExchange('mount-bottom', 'defenses/ryu-tanaka', 'defenses/gus/arena-pass', 'moves/ryu-tanaka/elevator-sweep');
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
    // Mute during the first half of the position. Re-enabling the announcer
    // must not play the remaining name and position or repeat the move.
    await interruptOn('positions/has/gus', 'mute');
    await choose('Advance to Mount');
    expected.push(...['defenses/gus', 'defenses/ryu-tanaka/arena-recover', 'moves/gus/arena-mount', 'positions/has/gus'].map(asset));
    await checkInterrupted('mute');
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
  await run(false, true);
} finally {
  await browser?.close();
  await server?.close();
}
