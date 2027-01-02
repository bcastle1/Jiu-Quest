// Run against a local Vite preview or the deployed Pages URL in a fresh Edge profile.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { studyPair, studyProfiles } from '../../../src/unreal/studyCast.js';
import { viewerFragment } from '../../../src/unreal/viewerProfiles.js';

const url = new URL(process.argv[2] || 'http://127.0.0.1:8963/armbar/');
const dir = fileURLToPath(new URL('../Local/', import.meta.url));
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-gpu'] });
try {
  const unsupported = await browser.newPage({ viewport: { width: 375, height: 740 } });
  await unsupported.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  await unsupported.goto(url.href, { waitUntil: 'commit' });
  const film = unsupported.getByRole('link', { name: 'Watch the film' });
  await film.waitFor({ state: 'visible', timeout: 45000 });
  await unsupported.screenshot({ path: dir + 'fallback.png' });
  const video = await unsupported.request.head(new URL(await film.getAttribute('href'), url).href);
  assert.equal(video.ok(), true);
  assert.match(video.headers()['content-type'], /^video\/mp4/);
  await unsupported.close();
  console.log('The film is available without WebGPU.');

  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const requests = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.context().on('response', response => {
    if (!response.url().startsWith(url.href) || response.fromServiceWorker()) return;
    if (!response.ok() && response.status() !== 304) errors.push([response.url(), response.status()]);
    requests.push({ path: new URL(response.url()).pathname, bytes: Number(response.headers()['content-length']) || 0 });
  });
  // Exercise coexistence with the personalisation worker already used by some returning players.
  await page.goto(new URL('/', url).href);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/jiuquest-cast-worker.js', { type: 'module', scope: '/' });
    await navigator.serviceWorker.ready;
  });
  for (const visit of ['cold', 'return']) {
    requests.length = 0;
    const viewer = new URL(url);
    const bald = { look: 'unreal', athleteHair: 'shaved', athleteHairStyled: true };
    const fighters = [
      { ...bald, athleteFace: 'omari', athleteSkinTone: '#f1c6a8', athleteFacialHair: 'goatee', stripes: 3 },
      { ...bald, athleteFace: 'bruce', athleteSkinTone: '#120805', athleteHairStyled: visit === 'return' },
    ];
    const pair = studyPair(...fighters);
    viewer.searchParams.set('technique', visit === 'cold' ? 'rear-naked-choke' : 'trap-roll-escape');
    viewer.searchParams.set('performer', visit === 'cold' ? 'fighter' : 'opponent');
    viewer.hash = visit === 'cold' ? 'cast=' + pair.join('~') : viewerFragment(pair, studyProfiles(...fighters));
    const playing = page.waitForEvent('console', { predicate: m => /JQ_HUD \d+ [\d.]+ [1-9]\d+ 1/.test(m.text()), timeout: 120000 });
    await page.goto(viewer.href, { waitUntil: 'commit' });
    await playing;
    assert.equal(await page.locator('#canvas').getAttribute('data-profile-heads'), 'omari|bruce',
      'Unreal sampled both roster profiles onto the fitted heads before playback');
    const args = await page.evaluate(() => window.ueExtraArgs);
    assert.ok(args.includes('-JQPlayer=shaved-' + pair[0]));
    assert.ok(args.includes('-JQRival=' + (visit === 'return' ? 'shaved-' : '') + pair[1]));
    assert.equal(args.includes('-JQBlue'), visit === 'return');
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), url.href);
    assert.equal(await page.evaluate(async () => new URL((await navigator.serviceWorker.getRegistration('/')).active.scriptURL).pathname), '/jiuquest-cast-worker.js');
    await page.locator('#cover').waitFor({ state: 'hidden' });
    await page.screenshot({ path: dir + visit + '.png' });
    const modules = requests.filter(r => r.path.endsWith('.gz.bin')).length;
    console.log(visit, { modules, bytesWithLengthHeader: requests.reduce((n, r) => n + r.bytes, 0), errors });
    assert.equal(modules, visit === 'cold' ? 1 : 0);
    assert.deepEqual(errors, []);
  }
} finally { await browser.close(); }
