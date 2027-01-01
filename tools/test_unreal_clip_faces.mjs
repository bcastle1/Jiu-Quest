// Check the white player's face through Fighter Creator, Training, and the real video transport.
// Run against a local release build or set JIUQUEST_PREVIEW_URL to the deployed build.
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { createFighter, defaultNpcs } from '../src/storage.js';
import mountedFilm from '../src/unreal/clipFaceTracks/film-fighter.json' with { type: 'json' };
import { assertPlayerPixels } from './clip_face_browser_checks.mjs';
import { CARD, curriculumMove, openTrainingTechnique, techniqueStage } from './unreal_technique_checks.mjs';

async function checkPresentedFrames(stage, fps) {
  const samples = await stage.evaluate((element, fps) => new Promise((resolve, reject) => {
    const video = element.querySelector('video');
    const canvas = element.querySelector('canvas.technique-face-canvas');
    const samples = [];
    let request;
    const timeout = setTimeout(() => {
      video.cancelVideoFrameCallback(request);
      reject(new Error('Timed out collecting decoded video frames'));
    }, 10000);
    function presented(_, { mediaTime }) {
      // The animation tick follows this frame's video callbacks, including the
      // actual canvas paint. Sample during playback, before pause or seek can redraw it.
      requestAnimationFrame(() => {
        samples.push([mediaTime, Number(canvas.dataset.frame)]);
        if (samples.length < 14) request = video.requestVideoFrameCallback(presented);
        else { clearTimeout(timeout); resolve(samples); }
      });
    }
    request = video.requestVideoFrameCallback(presented);
  }), fps);
  assert.ok(samples.some(([time]) => Math.floor(time * fps + 1e-6) < Math.round(time * fps)), 'Decoded timestamps exercise microsecond truncation');
  for (const [time, painted] of samples) {
    assert.equal(painted, Math.round(time * fps), `The source frame at ${time}s and ${fps} fps uses its own face and occlusion`);
  }
}

const artifacts = resolve(process.env.JIUQUEST_BROWSER_ARTIFACTS || 'tmp/browser', 'clip-faces');
const server = process.env.JIUQUEST_PREVIEW_URL ? null : await preview({ preview: { port: 0, host: '127.0.0.1' } });
const base = process.env.JIUQUEST_PREVIEW_URL || `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({
  headless: true, args: ['--enable-unsafe-swiftshader'],
  ...(process.env.JIUQUEST_BROWSER_CHANNEL && { channel: process.env.JIUQUEST_BROWSER_CHANNEL }),
  ...(process.env.JIUQUEST_BROWSER_EXECUTABLE && { executablePath: process.env.JIUQUEST_BROWSER_EXECUTABLE }),
});
await mkdir(artifacts, { recursive: true });
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: 'reduce' });
    await enableFullCurriculum(context);
    // The pixel reference uses the film's original skin tone and no beard.
    const stock = createFighter({ id: 'stock' });
    const rival = { ...defaultNpcs[0], belt: 'brown', stripes: 3 };
    await context.addInitScript(state => {
      if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify(state));
    }, { gusStarterApplied: true, selectedFighterId: stock.id, fighters: [stock], selectedOpponentId: rival.id, npcs: [rival] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    const nav = label => page.getByRole('button', { name: label, exact: true }).click();
    const stage = techniqueStage(page, CARD);
    async function choose(face, rivalFace) {
      await nav('Profile');
      await page.locator('.athlete-head-section[data-part="face"] > summary').click();
      await page.getByRole('group', { name: 'Face', exact: true }).locator(`button[data-option="${face}"]`).click();
      await page.waitForFunction(value => JSON.parse(localStorage.getItem('jiuquest:v1'))?.fighters?.[0]?.athleteFace === value, face);
      if (rivalFace) {
        await page.evaluate(({ rival, face }) => {
          const saved = JSON.parse(localStorage.getItem('jiuquest:v1'));
          saved.npcs = [{ ...rival, look: 'unreal', athleteFace: face }];
          saved.selectedOpponentId = rival.id;
          localStorage.setItem('jiuquest:v1', JSON.stringify(saved));
        }, { rival: defaultNpcs[0], face: rivalFace });
      }
      await page.reload();
      await nav('Training');
    }
    async function scrub(frame) {
      const slider = stage.getByRole('slider', { name: 'Review movement' });
      await slider.fill(String(frame));
      await stage.locator(`canvas.technique-face-canvas[data-frame="${frame}"]:visible`).waitFor();
      assert.equal(await stage.locator('video').evaluate(v => v.paused), true);
    }
    // This suite exercises the registered face tracks on the original double-leg take.
    await page.goto(base + '?studies=off');
    const hashes = [];
    for (const face of ['aera', 'mateo']) {
      await choose(face);
      const delayBody = width === 1440 && face === 'aera';
      const bodyUrl = '**/body-leg-hook-white-084.webp*';
      let releaseBody, bodyRequested = false;
      if (delayBody) {
        const held = new Promise(resolve => { releaseBody = resolve; });
        await page.route(bodyUrl, async route => { bodyRequested = true; await held; await route.continue(); }, { times: 1 });
      }
      await openTrainingTechnique(page, curriculumMove('leg_hook_takedown'));
      await stage.getByRole('button', { name: 'Play', exact: true }).waitFor();
      const bodyTrack = face === 'aera' ? 'leg-hook' : undefined;
      const beltTrack = 'leg-hook';
      hashes.push(await assertPlayerPixels(stage, { face, bodyTrack, beltTrack, frame: 0, center: [732, 126], radius: 96, poster: true, preserved: [805, 112] }));
      await stage.getByRole('button', { name: 'Play', exact: true }).click();
      await page.waitForFunction(() => Number(document.querySelector('.training-animation-card .technique-face-canvas')?.dataset.frame) > 2);
      if (face === 'aera') await checkPresentedFrames(stage, 30);
      await stage.getByRole('button', { name: 'Pause', exact: true }).click();
      await scrub(48);
      await assertPlayerPixels(stage, { face, bodyTrack, beltTrack, frame: 48, center: [819, 145], radius: 98 });
      const tapeCount = await stage.locator('canvas.technique-face-canvas').evaluate(canvas => {
        const strip = canvas.getContext('2d').getImageData(844, 316, 1, 21).data;
        let count = 0, onTape = false;
        for (let i = 0; i < strip.length; i += 4) {
          const bright = strip[i] > 105 && strip[i+1] > 100 && strip[i+2] > 95;
          if (bright && !onTape) count++;
          onTape = bright;
        }
        return count;
      });
      assert.equal(tapeCount, rival.stripes, 'The exposed rival tail displays exactly the earned tape');
      await page.screenshot({ path: resolve(artifacts, `leg-hook-${width}-${face}.png`) });
      if (delayBody) {
        const target = { face, beltTrack, frame: 90, center: [813, 285], radius: 98 };
        // Keep this sheet unavailable across two separate seeks. The picture
        // and registered face must follow the transport throughout the delay.
        const request = bodyRequested ? Promise.resolve() : page.waitForRequest(bodyUrl);
        await Promise.all([request, scrub(87)]);
        await scrub(target.frame);
        await assertPlayerPixels(stage, target);
        const bodyChanged = previous => {
          const canvas = document.querySelector('.training-animation-card .technique-face-canvas');
          const data = canvas.getContext('2d').getImageData(670, 350, 260, 90).data;
          let hash = 2166136261;
          for (let i = 0; i < data.length; i += 4) hash = Math.imul(hash ^ data[i], 16777619);
          return previous === null ? hash : hash !== previous;
        };
        const initial = await page.evaluate(bodyChanged, null);
        releaseBody();
        await page.waitForFunction(bodyChanged, initial);
        await assertPlayerPixels(stage, { ...target, bodyTrack });
      }
    }
    assert.notEqual(hashes[0], hashes[1], 'Saved faces produce distinct player-head pixels on the identical poster');
    await openTrainingTechnique(page, curriculumMove('double_leg'));
    const doubleLeg = { face: 'mateo', beltTrack: 'double-leg' };
    await assertPlayerPixels(stage, { ...doubleLeg, frame: 63, center: [890, 350], radius: 110, poster: true, hidden: true });
    await scrub(30);
    await assertPlayerPixels(stage, { ...doubleLeg, frame: 30, center: [689, 321], radius: 97, preserved: [680, 297] });
    await scrub(42);
    await assertPlayerPixels(stage, { ...doubleLeg, frame: 42, center: [805, 325], radius: 98, hidden: true });
    await scrub(84);
    await assertPlayerPixels(stage, { ...doubleLeg, frame: 84, center: [946, 359], radius: 100 });
    const angleUrl = '**/film-head-angles/mateo.json*';
    let releaseAngles;
    const held = new Promise(resolve => { releaseAngles = resolve; });
    await page.route(angleUrl, async route => { await held; await route.continue(); }, { times: 1 });
    const requested = page.waitForRequest(angleUrl);
    await openTrainingTechnique(page, curriculumMove('straight_armlock_mount'));
    await requested;
    await stage.locator('canvas.technique-face-canvas:visible').waitFor();
    await stage.getByRole('button', { name: 'Play', exact: true }).click();
    await checkPresentedFrames(stage, 24);
    await scrub(150);
    const canvas = stage.locator('canvas.technique-face-canvas');
    const flat = await canvas.evaluate(el => Array.from(el.getContext('2d').getImageData(467, 176, 74, 56).data));
    releaseAngles();
    await page.waitForFunction(before => {
      const canvas = document.querySelector('.training-animation-card canvas.technique-face-canvas');
      const now = canvas.getContext('2d').getImageData(467, 176, 74, 56).data;
      return canvas.dataset.frame === '150' && now.some((value, i) => Math.abs(value - before[i]) > 8);
    }, flat);
    assert.ok(await stage.locator('video').evaluate(video => video.paused), 'Late angle art upgrades the paused frame without restarting the film');
    await choose('tuya', 'jelena');
    await openTrainingTechnique(page, curriculumMove('straight_armlock_mount'));
    await scrub(134);
    const collarError = await stage.locator('.technique-face-canvas').evaluate(async (shown, plate) => {
      // The smaller navy hand uncovers a short run of white collar beneath
      // the selected chin. The original face must remain removed here.
      const image = new Image();
      image.src = plate.src;
      await image.decode();
      const [x, y, , , left, top] = plate.cell;
      const col = 494, row = 235, width = 10, height = 6;
      const reference = new OffscreenCanvas(width, height).getContext('2d');
      reference.drawImage(image, x + col - left, y + row - top, width, height, 0, 0, width, height);
      const expected = reference.getImageData(0, 0, width, height).data;
      const actual = shown.getContext('2d').getImageData(col, row, width, height).data;
      return Math.max(...actual.map((value, i) => Math.abs(value - expected[i])));
    }, { src: mountedFilm.cleanup.src, cell: mountedFilm.cleanup.cells[134] });
    assert.ok(collarError <= 2, `The fitted hand reveals the original clean collar (error ${collarError})`);
    if (width === 1440) {
      async function facePixels(tone) {
        await page.evaluate(tone => {
          const save = JSON.parse(localStorage.getItem('jiuquest:v1'));
          const player = save.fighters.find(f=>f.id===save.selectedFighterId) || save.fighters[0];
          Object.assign(player,{look:'unreal',athleteFace:'original',athleteSkinTone:tone});
          save.npcs = [{...save.npcs[0],look:'unreal',athleteFace:'original',athleteSkinTone:null}];
          localStorage.setItem('jiuquest:v1',JSON.stringify(save));
        },tone);
        await page.reload();
        await nav('Training');
        await openTrainingTechnique(page,curriculumMove('straight_armlock_mount'));
        const canvas=stage.locator('canvas.technique-face-canvas:visible[data-frame="0"]');
        await canvas.waitFor();
        return canvas.evaluate(el=>{
          const ctx=el.getContext('2d');
          return [[649,199,54,49],[642,432,25,19],[400,400,16,16]]
            .map(([x,y,w,h])=>Array.from(ctx.getImageData(x,y,w,h).data));
        });
      }
      const neutral=await facePixels(null);
      const fitted=await facePixels('#120805');
      const patches=neutral.map((bytes,k)=>{
        let warm=0, changed=0;
        for(let i=0;i<bytes.length;i+=4) {
          if(bytes[i]<35 || bytes[i]-bytes[i+1]<8 || bytes[i]-bytes[i+2]<15) continue;
          warm++;
          if(bytes[i]-fitted[k][i]>8) changed++;
        }
        return {warm,changed};
      });
      assert.ok(patches[0].warm>300 && patches[0].changed/patches[0].warm>.83,
        'The selected midtones cover the entire registered face, including skin over the other take: '+JSON.stringify(patches));
      assert.ok(patches[1].changed<patches[1].warm*.1+2,'The other head retains its authored skin');
      assert.deepEqual(neutral[2],fitted[2],'A distant piece of mat stays unchanged');
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  process.stdout.write('Saved faces, isolated player pixels, occlusion, reduced motion and seek passed at 1440px and 390px.\n');
} finally {
  await browser.close();
  await server?.close();
}
