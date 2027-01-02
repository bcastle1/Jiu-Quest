// Verifies the background music in the built site in a real browser: every
// screen plays the song and intensity the soundtrack gives it, the music
// crossfades from one to the next without stopping, a song the player comes
// back to has kept its place, a song the player picks either stays on every
// screen or lasts until the screen changes, the choices are kept, and a pack
// that cannot be fetched turns the music off with a message.
//
// Licensed music is not in the repository, so the checks play small test tones
// packed the same way and served by this script. When the build under test
// does carry licensed music, its own songs are also loaded and checked.
// Sound is muted. Nothing here runs Unity, Unreal or any stream.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { encodeMusicPack } from '../src/audio/musicPack.js';
import { MUSIC_FADE_SECONDS, SONG_FADE_OUT_SECONDS } from '../src/audio/musicEngine.js';
import { licensedTracksFrom, pageMusic, SOUNDTRACK_TITLE } from '../src/audio/musicLibrary.js';
import { defaultMusicTracks } from '../src/storage.js';
import { runnerNetwork } from './runner_network.mjs';

const root = resolve('dist');
const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'music-engine');
await mkdir(artifacts, { recursive: true });
const checks = [], errors = [], consoleErrors = [], failedResponses = [], measurements = [];
const runner = runnerNetwork('music-engine');
// --disable-audio-output gives the browser a stand-in sound device, so the audio clock runs on
// a build server that has no sound hardware, and nothing is heard on a computer that has.
const browserOptions = { headless: true, args: ['--enable-unsafe-swiftshader', '--mute-audio', '--disable-audio-output'],...(process.env.JIUQUEST_BROWSER_CHANNEL ? { channel: process.env.JIUQUEST_BROWSER_CHANNEL } : {}), ...(process.env.JIUQUEST_BROWSER_EXECUTABLE ? { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE } : {}) };
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.jqm': 'application/octet-stream' };
const report = { startedAtUtc: new Date().toISOString(), status: 'running', scope: 'Background music in desktop Chromium at 1440 pixels, and the track menu also at a 390 pixel phone size with touch emulation; muted, with test tones in place of licensed songs. No physical device, no other browser, and nobody listened.' };
const DESKTOP = { name: 'desktop', touch: false, options: { viewport: { width: 1440, height: 900 } } };
const PHONE = { name: 'phone', touch: true, options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } };
const SAVED_TRACKS = defaultMusicTracks.filter((track) => track.playerEnabled !== false).map((track) => track.title);
const TEST_BASE = '/assets/audio/licensed-test/';
const PREROLL = 0.5;
let browser, server, page, base;

// ---- Test songs: a steady tone per level, whole cycles per loop, so each loop is seamless.
// They carry the ids the soundtrack names, so each screen finds its song. ----

function toneLoop(hz, loopSeconds) {
  const rate = 8000;
  const total = Math.round((loopSeconds + 2 * PREROLL) * rate);
  const wav = Buffer.alloc(44 + total * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + total * 2, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(total * 2, 40);
  for (let index = 0; index < total; index += 1) wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * ((index / rate) - PREROLL)) * 12000), 44 + index * 2);
  return new Uint8Array(wav);
}
// Each pitch names just one song and level. Keep the expected mixes independent of the app.
function testSong(id, title, level, pitch, loopSeconds = 2) {
  return { id, title, level, loopSeconds, tones: { 1: pitch, 2: pitch + 10, 3: pitch + 20 } };
}
const SONG_LIST = [
  testSong('fist-fight', 'Fist Fight', 1, 200),
  testSong('in-the-storm', 'In The Storm', 2, 230, 3),
  testSong('sneak-attack', 'Sneak Attack', 1, 260, 2.5),
  testSong('binder', 'Binder', 1, 290, 4),
  testSong('homebound', 'Homebound', 1, 320),
  testSong('momentum-shift', 'Momentum Shift', 1, 350),
  testSong('time-crunch', 'Time Crunch', 1, 380, 3.5),
  testSong('clutch-kick', 'Clutch Kick', 1, 410, 3),
  testSong('dreamscape', 'Dreamscape', 1, 440),
  testSong('midnight', 'Midnight', 1, 470),
  testSong('skunkworks', 'Skunkworks', 1, 500),
  testSong('fight', 'Fight', 3, 530),
  testSong('recollect', 'Recollect', 3, 560),
  testSong('working', 'Working', 3, 590),
];
const SONGS = Object.fromEntries(SONG_LIST.map((song) => [song.id, song]));
const adaptive = testSong('adaptive', 'Adaptive', null, 620);
const SONG_TITLES = SONG_LIST.map((song) => song.title);
const packs = new Map();
const testIndex = (songs, missing = []) => ({
  version: 1,
  base: TEST_BASE,
  tracks: songs.map((song) => ({
    id: song.id, title: song.title, credit: 'Test tones', mood: 'Test tones', bpm: 120, loopSeconds: song.loopSeconds, prerollSeconds: PREROLL,
    files: Object.fromEntries([1, 2, 3].map((level) => [level, `${song.id}.${level}${missing.includes(`${song.id}.${level}`) ? '.missing' : ''}.jqm`])),
  })),
});
for (const song of [...SONG_LIST, adaptive]) for (const level of [1, 2, 3]) packs.set(`${song.id}.${level}.jqm`, encodeMusicPack(toneLoop(song.tones[level], song.loopSeconds), 1000 + level));

async function staticSite() {
  await stat(resolve(root, 'index.html'));
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      if (pathname.startsWith(TEST_BASE)) {
        const pack = packs.get(pathname.slice(TEST_BASE.length));
        if (!pack) { response.writeHead(404); response.end('Not found'); return; }
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
        response.end(Buffer.from(pack));
        return;
      }
      const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return; }
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      response.end(body);
    } catch { response.writeHead(404); response.end('Not found'); }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  runner.serving(server);
  return `http://127.0.0.1:${server.address().port}`;
}

// Runs in the page before the app: records what the music engine asks Web Audio and
// <audio> to do. `licensed` is the index the app should believe this build carries;
// undefined leaves the build's own.
function watchAudio(licensed) {
  // Isolate the music player from the Academy's separate announcement player.
  localStorage.setItem('jiuquest:announcer', 'off');
  if (licensed !== undefined) window.__jqLicensedMusicForTests = licensed;
  const seen = { sources: [], contexts: 0, elements: [], reachSpeakers: 0 };
  window.__music = seen;
  // Whether anything is wired to the speakers at all: sound nobody can hear would pass every other check.
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function connectWatched(target, ...rest) {
    if (target instanceof AudioDestinationNode) {
      seen.reachSpeakers += 1;
      seen.master = this;
    }
    return connect.call(this, target, ...rest);
  };
  const NativeContext = window.AudioContext;
  window.AudioContext = class extends NativeContext {
    constructor(...settings) { super(...settings); seen.contexts += 1; seen.context = this; }
  };
  const createSource = BaseAudioContext.prototype.createBufferSource;
  BaseAudioContext.prototype.createBufferSource = function createWatchedSource() {
    const node = createSource.call(this);
    const record = {};
    seen.sources.push(record);
    const start = node.start.bind(node);
    const stop = node.stop.bind(node);
    node.start = (when, offset) => {
      // A test tone's pitch says which song and level this is: count zero crossings over one second.
      const data = node.buffer.getChannelData(0);
      const rate = node.buffer.sampleRate;
      let crossings = 0;
      for (let index = Math.round(rate * 0.6) + 1; index < Math.round(rate * 1.6) && index < data.length; index += 1) if ((data[index - 1] < 0) !== (data[index] < 0)) crossings += 1;
      record.start = { when, offset, loop: node.loop, loopStart: node.loopStart, loopEnd: node.loopEnd, seconds: node.buffer.duration, hz: Math.round(crossings / 2) };
      return start(when, offset);
    };
    node.stop = (when) => { record.stop = when; return stop(when); };
    return node;
  };
  const NativeAudio = window.Audio;
  window.Audio = function WatchedAudio(source) {
    const element = new NativeAudio(source);
    const record = { source, plays: 0, pauses: 0, element };
    seen.elements.push(record);
    const play = element.play.bind(element);
    const pause = element.pause.bind(element);
    element.play = () => { record.plays += 1; return play(); };
    element.pause = () => { record.pauses += 1; return pause(); };
    return element;
  };
}

async function preparePage(licensed, { expectMissing = [], size = DESKTOP } = {}) {
  const context = await browser.newContext({ deviceScaleFactor: 1, ...size.options });
  await enableFullCurriculum(context);
  await context.addInitScript(watchAudio, licensed);
  page = await context.newPage();
  const expected = (url) => expectMissing.some((name) => url.includes(name));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() !== 'error') return; const entry = { text: message.text(), location: message.location() }; if (!runner.take(entry) && !expected(entry.location.url || '')) consoleErrors.push(entry); });
  page.on('response', (response) => { if (response.status() >= 400 && !expected(response.url())) failedResponses.push({ url: response.url(), status: response.status() }); });
  return context;
}

async function open(licensed, options) {
  const context = await preparePage(licensed, options);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await navButton('Overview').waitFor();
  return context;
}
const reload = async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await navButton('Overview').waitFor(); };

const soon = (waiting, message) => waiting.catch((error) => assert.fail(`${message}: that did not happen (${error.name})`));
const navButton = (name) => page.getByRole('navigation', { name: 'Main', exact: true }).getByRole('button', { name, exact: true });
const goTo = async (name) => { await navButton(name).click(); await soon(page.waitForFunction((label) => document.querySelector('nav[aria-label="Main"] [aria-current="page"]')?.getAttribute('aria-label') === label, name), `${name} opens`); };
const musicToggle = () => page.locator('.music-toggle');
const trackButton = () => page.locator('.player-track-trigger');
const trackShown = async () => (await trackButton().locator('span').textContent()).trim();
const shows = (title, what) => soon(page.waitForFunction((expected) => document.querySelector('.player-track-trigger span')?.textContent.trim() === expected, title), `${what}: the music button names ${title}`);
const openMenu = async () => { if (!(await page.locator('.player-track-menu').count())) await trackButton().click(); await page.locator('.player-track-menu').waitFor(); };
const closeMenu = async () => { if (await page.locator('.player-track-menu').count()) await page.keyboard.press('Escape'); await page.locator('.player-track-menu').waitFor({ state: 'detached' }); };
// The menu as a player reads it: every entry, with a star on the selected one.
const menuEntries = async () => { await openMenu(); const entries = await page.locator('.player-track-menu button').evaluateAll((buttons) => buttons.map((button) => `${button.getAttribute('aria-pressed') === 'true' ? '*' : ''}${button.querySelector('span').textContent.trim()}`)); await closeMenu(); return entries; };
const chooseTrack = async (title) => { await openMenu(); await page.locator('.player-track-menu button').filter({ has: page.locator('span', { hasText: new RegExp(`^${title}$`) }) }).click(); await page.locator('.player-track-menu').waitFor({ state: 'detached' }); };
const keepOption = () => page.locator('.player-track-keep input');
const setKeep = async (keep) => { await openMenu(); if (keep) await keepOption().check(); else await keepOption().uncheck(); await closeMenu(); };
const sources = () => page.evaluate(() => window.__music.sources.map((source) => ({ start: source.start ?? null, stop: source.stop ?? null })));
const started = async (count, what) => { await soon(page.waitForFunction((n) => window.__music.sources.filter((source) => source.start).length >= n, count), what); return sources(); };
const audioState = () => page.evaluate(() => ({ contexts: window.__music.contexts, state: window.__music.context?.state ?? null, reachSpeakers: window.__music.reachSpeakers }));
const elements = () => page.evaluate(() => window.__music.elements.map((entry) => ({ source: entry.source, plays: entry.plays, pauses: entry.pauses, paused: entry.element.paused, loop: entry.element.loop, time: entry.element.currentTime })));
const savedMusic = () => page.evaluate(() => { for (const key of Object.keys(localStorage)) { try { const music = JSON.parse(localStorage.getItem(key))?.adminSettings?.music; if (music) return { selected: music.activeTrackId, keep: music.keepSongAcrossPages }; } catch { /* not the saved game */ } } return null; });
const close = (a, b, slack = 1e-6) => Math.abs(a - b) <= slack;
const expectMusicOn = async () => assert.equal(await musicToggle().getAttribute('aria-pressed'), 'true', 'music starts enabled');

// Each song has its own clock, started the first time it is heard: a voice of that song must
// start at the place the clock has reached.
const loopPosition = (when, songStart, loopSeconds) => (((when - songStart) % loopSeconds) + loopSeconds) % loopSeconds;
function assertVoice(voice, song, level, clocks, what) {
  assert.ok(voice?.start, `${what}: a voice was started`);
  assert.equal(voice.start.hz, song.tones[level], `${what}: it is ${song.title} at level ${level}`);
  assert.equal(voice.start.loop, true, `${what}: it loops`);
  assert.ok(close(voice.start.loopStart, PREROLL) && close(voice.start.loopEnd, PREROLL + song.loopSeconds), `${what}: it loops the loop region`);
  assert.ok(close(voice.start.seconds, song.loopSeconds + 2 * PREROLL, 0.01), `${what}: the whole pack was decoded`);
  if (!clocks.has(song.id)) clocks.set(song.id, voice.start.when);
  const position = loopPosition(voice.start.when, clocks.get(song.id), song.loopSeconds);
  assert.ok(close(voice.start.offset, PREROLL + position), `${what}: it starts where the song is (${voice.start.offset} against ${PREROLL + position})`);
}

// A Playwright evaluation or locator can activate the page. Measure the signal after
// the master gain entirely in-page and listen for it without touching the document.
function observeStartup() {
  let meter, connectedAt, reportedSuspension = false;
  const samples = new Float32Array(2048);
  const timer = setInterval(() => {
    const seen = window.__music;
    if (!seen?.master || !seen.sources[0]?.start) return;
    if (!meter) {
      meter = seen.master.context.createAnalyser();
      seen.master.connect(meter);
      connectedAt = performance.now();
    }
    meter.getFloatTimeDomainData(samples);
    const peak = Math.max(...samples);
    const { state, currentTime } = meter.context;
    if (peak > 0.001) clearInterval(timer);
    else if (state === 'suspended' && !reportedSuspension && performance.now() - connectedAt > 300) reportedSuspension = true;
    else return;
    const button = document.querySelector('.music-toggle');
    const rect = button.getBoundingClientRect();
    const control = { label: button.getAttribute('aria-label'), x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    console.log('JQ startup ' + JSON.stringify({ state, currentTime, peak, activated: navigator.userActivation.hasBeenActive, starts: seen.sources.length, control }));
  }, 50);
}

async function checkStartup(restricted) {
  const policy = restricted ? 'document-user-activation-required' : 'no-user-gesture-required';
  browser = runner.closingIdleFirst(await chromium.launch({ channel: 'chromium', ...browserOptions, args: [...browserOptions.args, `--autoplay-policy=${policy}`] }));
  const cases = restricted ? [DESKTOP, PHONE, { ...DESKTOP, name: 'music button' }] : [DESKTOP, PHONE];
  for (const size of cases) {
    const context = await preparePage(testIndex(SONG_LIST), { size });
    await context.addInitScript(observeStartup);
    const sample = async () => {
      const message = await page.waitForEvent('console', msg => msg.text().startsWith('JQ startup '));
      return JSON.parse(message.text().slice('JQ startup '.length));
    };
    const [initial] = await Promise.all([sample(), page.goto(base, { waitUntil: 'domcontentloaded' })]);
    assert.equal(initial.activated, false, 'no interaction before the first sample');
    let playing = initial;
    if (restricted) {
      assert.equal(initial.state, 'suspended');
      assert.equal(initial.peak, 0);
      assert.equal(initial.control.label, 'Play music');
      // Hold the mouse down until output is measured, so a click cannot wake playback.
      if (size.name === 'music button') {
        [playing] = await Promise.all([sample(), page.mouse.click(initial.control.x, initial.control.y)]);
      } else if (size.touch) {
        [playing] = await Promise.all([sample(), page.touchscreen.tap(4, 4)]);
      } else {
        [playing] = await Promise.all([sample(), page.mouse.down()]);
        await page.mouse.up();
      }
      assert.equal(playing.activated, true);
    }
    assert.equal(playing.state, 'running');
    await page.getByRole('button', { name: 'Turn music off', exact: true }).waitFor();
    assert.ok(playing.currentTime > 0 && playing.peak > 0.001, 'music reaches the output');
    assert.equal(playing.starts, 1, 'the first song starts once');
    measurements.push({ check: 'startup', size: size.name, policy, initial, playing });
    await context.close();
  }
  await browser.close();
}

// ---- A build without licensed music: the saved tracks, and no restart between screens ----
async function savedTrackKeepsPlaying() {
  const context = await open({ version: 1, tracks: [] });
  await expectMusicOn();
  assert.equal(await trackShown(), SAVED_TRACKS[0]);
  assert.deepEqual(await menuEntries(), [`*${SAVED_TRACKS[0]}`, ...SAVED_TRACKS.slice(1)], 'only the saved tracks are offered, the first one selected');
  await openMenu();
  assert.equal(await keepOption().count(), 0, 'with no soundtrack there is no option about going back to it');
  await closeMenu();
  await soon(page.waitForFunction(() => window.__music.elements.length === 1 && !window.__music.elements[0].element.paused && window.__music.elements[0].element.currentTime > 0.2), 'the track starts playing');
  const [{ plays }] = await elements();
  for (const view of ['Academy', 'Training', 'Lab', 'Profile', 'Overview']) await goTo(view);
  await page.waitForTimeout(400);
  const [playing, ...others] = await elements();
  assert.equal(others.length, 0, 'moving between screens does not start another player');
  assert.deepEqual([playing.plays, playing.pauses, playing.paused, playing.loop], [plays, 0, false, true], 'navigation leaves the same player running without another play request');
  assert.ok(playing.time > 0.5, 'and it kept its place instead of starting over');
  assert.equal(playing.source, defaultMusicTracks[0].url);
  assert.deepEqual(await sources(), [], 'a single hosted file needs no buffer sources');
  measurements.push({ check: 'saved track across screens', secondsPlayed: Number(playing.time.toFixed(2)) });
  await musicToggle().click();
  assert.equal(await musicToggle().getAttribute('aria-pressed'), 'false');
  const [stopped] = await elements();
  assert.deepEqual([stopped.paused, stopped.time], [true, 0], 'turning music off stops it');
  await reload();
  await goTo('Profile');
  assert.equal(await musicToggle().getAttribute('aria-pressed'), 'false', 'music stays off after a reload');
  assert.deepEqual(await elements(), [], 'a player who turned music off gets no autoplay attempt');
  await musicToggle().click();
  await expectMusicOn();
  await soon(page.waitForFunction(() => window.__music.elements[0]?.element.currentTime > 0), 'the switch restarts playback');
  await reload();
  await expectMusicOn();
  await context.close();
}

// ---- The soundtrack: a song and an intensity for each screen ----
async function soundtrackFollowsTheScreens() {
  const context = await open(testIndex(SONG_LIST));
  const clocks = new Map();
  await expectMusicOn();
  await shows('Fist Fight', 'on the home screen');
  assert.deepEqual(await menuEntries(), [`*${SOUNDTRACK_TITLE}`, ...SONG_TITLES, ...SAVED_TRACKS], 'the soundtrack leads the menu and is selected, then the songs, then the saved tracks');
  await openMenu();
  assert.equal(await keepOption().isChecked(), true, 'a picked song is kept on every screen unless the player says otherwise');
  const labels = await page.locator('.player-track-menu button em').allTextContents();
  const mixes = [null, 'Low', 'Medium', 'Full'];
  assert.deepEqual(labels.slice(1, SONG_LIST.length + 1).map((label) => label.split(' · ').at(-1)), SONG_LIST.map((song) => mixes[song.level]), 'the menu identifies the selected mix of each licensed song');
  await closeMenu();

  let voices = await started(1, 'the home song starts');
  assertVoice(voices[0], SONGS['fist-fight'], 1, clocks, 'home: Fist Fight, low');

  await goTo('Profile');
  voices = await started(2, 'the profile song starts');
  assertVoice(voices[1], SONGS['in-the-storm'], 2, clocks, 'profile: In The Storm, medium');
  assert.ok(close(voices[0].stop, voices[1].start.when + SONG_FADE_OUT_SECONDS + 0.05), 'the song before it stops when its fade-out is over');
  await shows('In The Storm', 'profile');

  await goTo('Training');
  voices = await started(3, 'the training song starts');
  assertVoice(voices[2], SONGS['sneak-attack'], 1, clocks, 'training: Sneak Attack, low');
  await goTo('Lab');
  voices = await started(4, 'the Lab song starts');
  assertVoice(voices[3], SONGS['clutch-kick'], 1, clocks, 'Lab: Clutch Kick, low');
  await shows('Clutch Kick', 'the Lab');

  await goTo('Academy');
  voices = await started(5, 'the Academy song starts');
  assertVoice(voices[4], SONGS['time-crunch'], 1, clocks, 'Academy: Time Crunch, low');
  await shows('Time Crunch', 'the Academy');
  await page.getByRole('button', { name: 'START', exact: true }).click();
  await page.waitForTimeout(350);
  assert.equal((await sources()).length, 5, 'starting a match does not touch the Academy song');

  // Home again, after the home song has had time to go round at least once: Fist Fight is
  // where it would have been had it played all along.
  await soon(page.waitForFunction(([startedAt, loopSeconds]) => window.__music.context.currentTime - startedAt > loopSeconds + 0.3, [clocks.get('fist-fight'), SONGS['fist-fight'].loopSeconds]), 'the home song has had time to go round');
  await goTo('Overview');
  voices = await started(6, 'the home song comes back');
  assertVoice(voices[5], SONGS['fist-fight'], 1, clocks, 'home again');
  assert.ok(voices[5].start.when - clocks.get('fist-fight') > SONGS['fist-fight'].loopSeconds, 'by now the home song has gone round at least once');
  await shows('Fist Fight', 'home again');
  await goTo('Insights');
  voices = await started(7, 'the Insights song starts');
  assertVoice(voices[6], SONGS.working, 3, clocks, 'Insights plays Working at full intensity');
  await shows('Working', 'Insights');
  const audio = await audioState();
  assert.deepEqual([audio.contexts, audio.state], [1, 'running'], 'one audio context carried all of it');
  assert.equal(audio.reachSpeakers, 1, 'and it is wired to the speakers, once: through the master volume');
  assert.deepEqual(await elements(), [], 'licensed songs use no <audio> element');
  measurements.push({ check: 'soundtrack', voices: voices.map((voice) => ({ hz: voice.start.hz, when: Number(voice.start.when.toFixed(3)), offset: Number(voice.start.offset.toFixed(3)) })) });

  await musicToggle().click();
  assert.equal(await musicToggle().getAttribute('aria-pressed'), 'false');
  voices = await sources();
  assert.ok(voices.every((voice) => voice.stop != null), 'turning music off stops every voice');
  await context.close();
}

// ---- A song the player picks: kept on every screen, or until the screen changes ----
async function pickedSongFollowsTheOption() {
  const context = await open(testIndex(SONG_LIST));
  let clocks = new Map();
  await expectMusicOn();
  let voices = await started(1, 'the home song starts');
  assertVoice(voices[0], SONGS['fist-fight'], 1, clocks, 'home');

  // Kept on every screen (the option as it comes).
  await chooseTrack('Binder');
  voices = await started(2, 'the picked song starts');
  assertVoice(voices[1], SONGS.binder, 1, clocks, 'Binder plays at low intensity');
  await shows('Binder', 'picked');
  assert.deepEqual(await savedMusic(), { selected: 'licensed-binder', keep: undefined });
  for (const view of ['Profile', 'Training', 'Lab', 'Academy', 'Insights']) {
    await goTo(view);
    await shows('Binder', view);
    await page.waitForTimeout(300);
    voices = await sources();
    assert.equal(voices.length, 2, `Binder keeps its low mix without restarting on ${view}`);
    assert.equal(voices[1].stop, null, 'the picked song keeps playing');
  }
  assert.deepEqual((await menuEntries()).filter((entry) => entry.startsWith('*')), ['*Binder'], 'the menu marks the picked song');

  // It is still the choice after a reload.
  await reload();
  assert.equal(await trackShown(), 'Binder', 'the picked song is still selected after a reload');
  clocks = new Map();
  await expectMusicOn();
  voices = await started(1, 'the picked song starts after a reload');
  assertVoice(voices[0], SONGS.binder, 1, clocks, 'after a reload');

  // Switching the option off: the song stays for this screen, and the soundtrack is back on the next.
  await setKeep(false);
  await page.waitForTimeout(300);
  assert.equal((await sources()).length, 1, 'switching the option does not interrupt the song');
  assert.equal(await trackShown(), 'Binder');
  assert.deepEqual(await savedMusic(), { selected: 'soundtrack', keep: false });
  await goTo('Profile');
  voices = await started(2, 'the soundtrack comes back on the next screen');
  assertVoice(voices[1], SONGS['in-the-storm'], 2, clocks, 'profile, back on the soundtrack');
  assert.deepEqual((await menuEntries()).filter((entry) => entry.startsWith('*')), [`*${SOUNDTRACK_TITLE}`]);

  // With the option off, a pick lasts until the screen changes, and is not saved as the choice.
  await chooseTrack('Sneak Attack');
  voices = await started(3, 'a song picked for this screen starts');
  assertVoice(voices[2], SONGS['sneak-attack'], 1, clocks, 'picked on the profile screen, low');
  assert.deepEqual(await savedMusic(), { selected: 'soundtrack', keep: false });
  assert.deepEqual((await menuEntries()).filter((entry) => entry.startsWith('*')), ['*Sneak Attack']);
  await goTo('Academy');
  voices = await started(4, 'the Academy song takes over');
  assertVoice(voices[3], SONGS['time-crunch'], 1, clocks, 'the Academy, back on the soundtrack');
  // Coming back to the screen where the pick was made does not bring it back.
  await goTo('Profile');
  voices = await started(5, 'the profile song plays');
  assertVoice(voices[4], SONGS['in-the-storm'], 2, clocks, 'profile again: its own song, not the earlier pick');

  // Switching the option on while a pick is playing makes that song the choice everywhere.
  await chooseTrack('Fist Fight');
  voices = await started(6, 'another pick starts');
  assertVoice(voices[5], SONGS['fist-fight'], 1, clocks, 'another pick on the profile screen, low');
  await setKeep(true);
  assert.deepEqual(await savedMusic(), { selected: 'licensed-fist-fight', keep: true });
  await goTo('Training');
  await shows('Fist Fight', 'the kept song in training');
  await page.waitForTimeout(300);
  assert.equal((await sources()).length, 6, 'the kept song plays through the screen change');

  // The soundtrack entry puts the game back in charge.
  await chooseTrack(SOUNDTRACK_TITLE);
  voices = await started(7, 'the soundtrack is chosen again');
  assertVoice(voices[6], SONGS['sneak-attack'], 1, clocks, 'training on the soundtrack');
  assert.deepEqual(await savedMusic(), { selected: 'soundtrack', keep: true });

  // A saved track can be the kept song too: it replaces the licensed voices, and survives a reload.
  await chooseTrack(SAVED_TRACKS[0]);
  await soon(page.waitForFunction(() => window.__music.elements.length === 1 && !window.__music.elements[0].element.paused), 'the saved track starts');
  voices = await sources();
  assert.ok(voices.every((voice) => voice.stop != null), 'every licensed voice was stopped');
  await goTo('Academy');
  await page.waitForTimeout(300);
  assert.deepEqual((await elements()).map((entry) => [entry.plays, entry.paused]), [[1, false]], 'it keeps playing in the Academy');
  await reload();
  assert.equal(await trackShown(), SAVED_TRACKS[0], 'a saved track the player chose stays chosen');
  // A blocked first press now starts playback. Mute only after it is running.
  await page.keyboard.press('Tab');
  await soon(page.waitForFunction(() => window.__music.elements[0]?.element.currentTime > 0), 'the restored track plays');
  await page.getByRole('button', { name: 'Turn music off', exact: true }).click();
  assert.equal(await musicToggle().getAttribute('aria-pressed'), 'false');

  // Returning players have the previous library stored on the device.
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('jiuquest:v1'));
    const music = state.adminSettings.music;
    music.tracks.push({ id: 'power-clash', title: 'Power Clash' }, 'Paradise Circuit', 'Dojo Pulse');
    music.activeTrackId = 'power-clash';
    localStorage.setItem('jiuquest:v1', JSON.stringify(state));
  });
  await reload();
  await shows('Fist Fight', 'a removed selection returns to the soundtrack');
  assert.deepEqual(await menuEntries(), [`*${SOUNDTRACK_TITLE}`, ...SONG_TITLES, 'Ascension Gate']);
  assert.equal((await savedMusic()).selected, 'soundtrack');
  await goTo('Insights');
  await shows('Working', 'Insights after restoring a previous save');
  assert.equal(await musicToggle().getAttribute('aria-pressed'), 'false', 'navigation respects music off');
  assert.deepEqual(await sources(), [], 'the soundtrack stays silent after loading a muted save');
  await context.close();
}

// A song outside the curated list still crossfades between the levels of the two screens.
async function unassignedSongFollowsScreenIntensity() {
  const context = await open(testIndex([adaptive]));
  const clocks = new Map();
  await shows(adaptive.title, 'the first licensed song is the fallback');
  await chooseTrack(adaptive.title);
  await expectMusicOn();
  let voices = await started(1, 'the unassigned song starts');
  assertVoice(voices[0], adaptive, 1, clocks, 'low at home');
  await goTo('Profile');
  voices = await started(2, 'the same song changes level');
  assertVoice(voices[1], adaptive, 2, clocks, 'medium in profile');
  assert.ok(close(voices[0].stop, voices[1].start.when + MUSIC_FADE_SECONDS + 0.05), 'two levels of one song crossfade over the level fade');
  await goTo('Training');
  voices = await started(3, 'the same song returns to low');
  assertVoice(voices[2], adaptive, 1, clocks, 'low in training');
  await context.close();
}

// ---- The complete track menu and the keep option, by keyboard and by touch ----
async function soundtrackMenuWorks(size) {
  const context = await open(testIndex(SONG_LIST), { size });
  await shows('Fist Fight', 'on the home screen');
  const rows = [SOUNDTRACK_TITLE, ...SONG_TITLES, ...SAVED_TRACKS];
  const press = (locator) => (size.touch ? locator.tap() : locator.click());
  await expectMusicOn();
  await started(1, 'the soundtrack starts by default');
  if (size.touch) await navButton('Overview').tap();
  else await page.keyboard.press('Tab');
  await soon(page.waitForFunction(() => window.__music.context.state === 'running'), 'the first gesture allows the soundtrack to play');
  await press(musicToggle());
  const focused = () => page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return 'the page body';
    if (element.matches('.player-track-trigger')) return 'the music button';
    if (element.matches('.player-track-keep input')) return 'the keep option';
    if (element.closest('.player-track-menu')) return `row: ${element.querySelector('span')?.textContent.trim()}`;
    return element.tagName.toLowerCase();
  });
  // Where the menu and the option are on screen, and what part of the option the menu shows.
  const layout = () => page.evaluate(() => {
    const box = (element) => { const rect = element.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }; };
    const menu = document.querySelector('.player-track-menu');
    return { menu: box(menu), keep: box(document.querySelector('.player-track-keep')), scrolls: menu.scrollHeight > menu.clientHeight + 1, viewport: { width: window.innerWidth, height: window.innerHeight } };
  });
  const optionInView = async (what) => {
    const { menu, keep, viewport } = await layout();
    assert.ok(menu.left >= 0 && menu.right <= viewport.width + 0.5 && menu.bottom <= viewport.height + 0.5, `${what}: the menu is inside the screen`);
    assert.ok(keep.top >= menu.top - 0.5 && keep.bottom <= menu.bottom + 0.5, `${what}: the keep option is in view inside the menu, not below its fold`);
  };

  if (size.touch) {
    await press(trackButton());
    await page.locator('.player-track-menu').waitFor();
    await optionInView('opened by touch');
    assert.deepEqual(await page.locator('.player-track-menu button span').allTextContents(), rows);
    // The option is switched by a tap, and the menu stays open for the pick that follows.
    await press(keepOption());
    assert.equal(await keepOption().isChecked(), false);
    assert.equal(await page.locator('.player-track-menu').count(), 1, 'switching the option leaves the menu open');
    assert.match(await page.locator('.player-track-keep').innerText(), /until you change pages/);
    await press(keepOption());
    assert.equal(await keepOption().isChecked(), true);
    assert.match(await page.locator('.player-track-keep').innerText(), /plays everywhere/);
    // A tap on the last row picks it, closes the menu and names it on the button.
    const last = page.locator('.player-track-menu button').last();
    await last.scrollIntoViewIfNeeded();
    await optionInView('scrolled to the last row');
    await press(last);
    await page.locator('.player-track-menu').waitFor({ state: 'detached' });
    await shows(rows.at(-1), 'picked by touch');
  } else {
    await trackButton().focus();
    await page.keyboard.press('Enter');
    await page.locator('.player-track-menu').waitFor();
    await optionInView('opened by keyboard');
    // Tab walks every row in order, then reaches the option.
    const walked = [];
    for (let index = 0; index < rows.length + 1; index += 1) { await page.keyboard.press('Tab'); walked.push(await focused()); }
    assert.deepEqual(walked, [...rows.map((title) => `row: ${title}`), 'the keep option']);
    await optionInView('with focus on the option');
    // Space switches the option; the menu stays open and focus stays on it.
    await page.keyboard.press('Space');
    assert.equal(await keepOption().isChecked(), false);
    assert.equal(await focused(), 'the keep option');
    await page.keyboard.press('Space');
    assert.equal(await keepOption().isChecked(), true);
    // Escape from the option closes the menu and puts focus back on the button, not on the page.
    await page.keyboard.press('Escape');
    await page.locator('.player-track-menu').waitFor({ state: 'detached' });
    assert.equal(await focused(), 'the music button');
    // A row chosen with Enter closes the menu, names the song on the button and keeps focus there.
    await page.keyboard.press('Enter');
    await page.locator('.player-track-menu').waitFor();
    for (let index = 0; index <= rows.indexOf('Binder'); index += 1) await page.keyboard.press('Tab');
    assert.equal(await focused(), 'row: Binder');
    await page.keyboard.press('Enter');
    await page.locator('.player-track-menu').waitFor({ state: 'detached' });
    await shows('Binder', 'picked by keyboard');
    assert.equal(await focused(), 'the music button');
  }
  // Pick two later tracks inside the scrolling list. The sticky option must leave them usable.
  const clocks = new Map();
  for (const [index, song] of [SONGS.skunkworks, SONGS.working].entries()) {
    await press(trackButton());
    const row = page.locator('.player-track-menu button').nth(rows.indexOf(song.title));
    await row.evaluate((button) => button.scrollIntoView({ block: 'center' }));
    await optionInView(`selecting ${song.title}`);
    await press(row);
    await shows(song.title, size.name);
    if (index === 0) await press(musicToggle());
    const voices = await started(index + 2, `${song.title} starts`);
    assertVoice(voices[index + 1], song, song.level, clocks, `${size.name}: ${song.title}`);
    assert.equal((await savedMusic()).selected, `licensed-${song.id}`);
  }
  measurements.push({ check: 'track menu with the soundtrack', size: size.name, rows: rows.length });
  await context.close();
}

// ---- A pack that cannot be fetched ----
async function missingPackTurnsMusicOff() {
  const context = await open(testIndex(SONG_LIST, ['fist-fight.1']), { expectMissing: ['.missing.jqm'] });
  const notice = page.locator('.app-feedback.error');
  await soon(notice.waitFor(), 'a message appears');
  assert.equal((await notice.locator('span').textContent()).trim(), 'Music could not play. Check your connection and try again.');
  assert.equal(await musicToggle().getAttribute('aria-pressed'), 'false', 'the music switch goes back to off');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('jiuquest:v1')).adminSettings.music.enabled), true, 'a load error does not save a mute preference');
  assert.deepEqual(await sources(), []);
  await context.close();
}

// ---- The licensed music this build really carries, when it carries any ----
async function shippedSongsLoad() {
  const indexFile = resolve(root, 'assets/audio/licensed/index.json');
  const shipped = existsSync(indexFile) ? licensedTracksFrom(JSON.parse(readFileSync(indexFile, 'utf8'))) : [];
  if (!shipped.length) return 'This build carries no licensed music, so only the test tones were played.';
  const context = await open(undefined);
  const home = pageMusic('dashboard', shipped);
  const lab = pageMusic('grappling', shipped);
  const arena = pageMusic('combat', shipped);
  const insights = pageMusic('progress', shipped);
  await shows(home.track.title, 'on the home screen');
  assert.deepEqual(await menuEntries(), [`*${SOUNDTRACK_TITLE}`, ...shipped.map((track) => track.title), ...SAVED_TRACKS]);
  await expectMusicOn();
  const fits = (voice, track, what) => {
    assert.equal(voice.start.loop, true);
    assert.ok(close(voice.start.loopStart, track.prerollSeconds) && close(voice.start.loopEnd, track.prerollSeconds + track.loopSeconds), `${what}: it loops the loop region its index names`);
    assert.ok(close(voice.start.seconds, track.loopSeconds + 2 * track.prerollSeconds, 0.06), `${what}: the pack decodes to the loop plus its two margins`);
  };
  let voices = await started(1, `${home.track.title} starts`);
  fits(voices[0], home.track, home.track.title);
  assert.ok(close(voices[0].start.offset, home.track.prerollSeconds));
  let previous = home;
  for (const [view, music] of [['Lab', lab], ['Academy', arena], ['Insights', insights]]) {
    await goTo(view);
    await shows(music.track.title, view);
    // A partial build may use the same fallback song on consecutive screens.
    if (music.track.id !== previous.track.id || music.level !== previous.level) {
      voices = await started(voices.length + 1, `${music.track.title} starts`);
    }
    fits(voices.at(-1), music.track, music.track.title);
    previous = music;
  }
  measurements.push({ check: 'shipped songs', home: home.track.title, lab: lab.track.title, arena: arena.track.title, insights: insights.track.title, decodedSeconds: voices.map((voice) => Number(voice.start.seconds.toFixed(3))) });
  await musicToggle().click();
  await context.close();
  return `The shipped songs loop over their indexed regions. Home plays ${home.track.title}, the Lab plays ${lab.track.title}, the Academy plays ${arena.track.title} and Insights plays ${insights.track.title}.`;
}

try {
  base = process.env.JIUQUEST_PREVIEW_URL?.replace(/\/$/, '') || await staticSite();
  await checkStartup(false);
  await checkStartup(true);
  checks.push('The desktop and phone produce a signal without input where autoplay is allowed, or on the first mouse press or tap where restricted.');
  browser = runner.closingIdleFirst(await chromium.launch(browserOptions));
  report.browserVersion = browser.version();

  await savedTrackKeepsPlaying();
  checks.push('Music defaults on, continues across screens and remembers both switch positions after a reload. A saved mute prevents playback on navigation.');

  await soundtrackFollowsTheScreens();
  checks.push('Home plays Fist Fight at low, Profile plays In The Storm at medium, Training plays Sneak Attack at low, the Lab plays Clutch Kick at low, the Academy plays Time Crunch at low and Insights plays Working at full. Each song crossfades in on one audio context and keeps its place when the player returns.');

  await pickedSongFollowsTheOption();
  checks.push('A picked song keeps its mix on every screen and survives a reload. With the option switched off it lasts until the screen changes. Switching the option carries the playing song over. Players can also choose the soundtrack or a saved track.');

  await unassignedSongFollowsScreenIntensity();
  checks.push('A licensed song without a fixed mix crossfades between screen intensities and keeps its place.');

  for (const size of [DESKTOP, PHONE]) await soundtrackMenuWorks(size);
  checks.push('All 14 licensed tracks show their mixes. Tab walks the rows and the keep option, Space switches it, Escape restores focus and Enter picks a song. At 390 pixels the menu stays on screen and a tap can pick the last row. Desktop and phone both play Skunkworks at low and Working at full.');

  await missingPackTurnsMusicOff();
  checks.push('A first song that cannot be fetched shows a message and turns the music switch off.');

  checks.push(await shippedSongsLoad());

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, [], 'Unexpected browser console errors');
  assert.deepEqual(failedResponses, [], 'Every file the pages ask for must load');
  report.status = 'passed';
  console.log(JSON.stringify({ checks, measurements, artifacts }, null, 2));
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true, timeout: 10000 }).catch(() => {});
  console.error(error); process.exitCode = 1;
} finally {
  Object.assign(report, { checkedAtUtc: new Date().toISOString(), checks, measurements, pageErrors: errors, consoleErrors, runnerErrors: runner.errors, failedResponses });
  await writeFile(resolve(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  if (browser) await browser.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
}
