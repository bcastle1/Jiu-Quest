// Run against a built dist or JIUQUEST_PREVIEW_URL. Intercept the new tab at
// the document so the check can also run on production without fetching Unreal.
import assert from 'node:assert/strict';
import { chromium, devices, webkit } from 'playwright';
import { preview } from 'vite';
import { openingDownloadMB } from '../src/animation/openingDownload.js';
import { gameplayClipViews, STRAIGHT_ARM_LOCK_CLIP_ID } from '../src/unreal/gameplayClips.js';
import { CARD, curriculumMove, openTrainingTechnique, techniqueStage } from './unreal_technique_checks.mjs';

const target = process.env.JIUQUEST_PREVIEW_URL;
const server = target ? null : await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
const url = target || server.resolvedUrls.local[0];
const [{ viewerMB }] = gameplayClipViews(STRAIGHT_ARM_LOCK_CLIP_ID);

async function check(engine, options, device) {
  const browser = await engine.launch(options);
  try {
    const context = await browser.newContext({ ...device, serviceWorkers: 'block', reducedMotion: 'reduce' });
    const requests = [];
    await context.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      if (/^\/armbar\/|\/(straight-arm-lock-opening|opening)\.glb$|\/OpeningOrbitView[^/]*\.js$/i.test(path)) {
        requests.push(path);
        return route.fulfill({ contentType: 'text/html', body: '<title>Viewer</title>' });
      }
      if (route.request().method() !== 'GET') return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Training', exact: true }).click();
    await openTrainingTechnique(page, curriculumMove(STRAIGHT_ARM_LOCK_CLIP_ID));
    const stage = techniqueStage(page, CARD);
    const full = stage.locator('.unreal-clip-full-view');
    const opening = stage.getByRole('button', { name: '3D opening view' });
    const dialog = page.locator('dialog.download-confirmation');
    const activate = control => device.hasTouch ? control.tap() : control.click();
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    const proceed = dialog.getByText('Continue', { exact: true });
    for (const [button, size] of [[full, viewerMB], [opening, openingDownloadMB]]) {
      await activate(button);
      await dialog.waitFor();
      assert.ok((await dialog.innerText()).includes(size + ' MB'));
      for (const control of [cancel, proceed]) {
        const { x, y, width, height } = await control.boundingBox();
        const viewport = page.viewportSize();
        assert.ok(width >= 44 && height >= 44 && x >= 0 && y >= 0 &&
          x + width <= viewport.width && y + height <= viewport.height, 'Visible tap target');
      }
      if (process.env.JIUQUEST_BROWSER_ARTIFACTS) {
        const name = engine.name() + (button === full ? '-full' : '-opening');
        await page.screenshot({ path: process.env.JIUQUEST_BROWSER_ARTIFACTS + '/' + name + '.png', scale: 'css' });
      }
      await activate(cancel);
      await dialog.waitFor({ state: 'detached' });
      assert.ok(await button.evaluate(el => el === document.activeElement), 'Focus returns to the trigger');
      assert.equal(context.pages().length, 1);
      assert.deepEqual(requests, [], 'Cancel never starts a download');
    }
    await activate(full);
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await activate(full);
    await dialog.waitFor();
    assert.deepEqual(requests, [], 'Only Continue can open the viewer');
    const opened = context.waitForEvent('page');
    await activate(proceed);
    const popup = await opened;
    await popup.waitForLoadState('domcontentloaded');
    assert.match(popup.url(), /\/armbar\/#cast=[^&~]+~[^&~]+&heads=[^&~]+~[^&~]+$/);
    assert.deepEqual(requests, ['/armbar/']);
    await popup.close();
    await dialog.waitFor({ state: 'hidden' });
    console.log(engine.name(), 'passed both size prompts, Cancel, Escape and full viewer launch');
  } finally {
    await browser.close();
  }
}

try {
  await check(chromium, { args: ['--mute-audio', '--enable-unsafe-swiftshader'] }, { viewport: { width: 1280, height: 860 } });
  await check(webkit, { executablePath: process.env.JIUQUEST_WEBKIT }, devices['iPhone 13']);
} finally {
  await server?.close();
}
