// Compare the displayed composite with the browser's own decoded frame. The
// reference boxes were measured on the original movie independently of runtime tracking.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function assertPlayerPixels(stage, { face, frame, center, radius, poster = false, hidden = false, preserved, bodyTrack, beltPanel }) {
  const fit = bodyTrack ? '[data-body-fit="ready"]' : '';
  const canvas = stage.locator(`canvas.technique-face-canvas[data-face="${face}"][data-frame="${frame}"]${fit}:visible`);
  await canvas.waitFor();
  let bodyPatch;
  if (bodyTrack) {
    const url = new URL('../src/unreal/clipFaceTracks/body-' + bodyTrack + '.json', import.meta.url);
    const track = JSON.parse(await readFile(url, 'utf8'));
    const sheet = track.white.sheets.findLast(row => row.firstFrame <= frame);
    bodyPatch = poster && track.poster?.white || { src: sheet.src, cell: sheet.cells[frame - sheet.firstFrame] };
  }
  const result = await canvas.evaluate(async (shown, sample) => {
    const video = shown.parentElement.querySelector('video');
    let source = video;
    if (sample.poster) {
      source = new Image();
      source.src = video.poster;
      await source.decode();
    }
    const { width, height } = shown;
    const ref = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    ref.drawImage(source, 0, 0, width, height);
    const raw = ref.getImageData(0, 0, width, height).data;
    if (sample.bodyPatch) {
      const { src, cell: [x,y,w,h,left,top] } = sample.bodyPatch;
      const plate = new Image();
      plate.src = src;
      await plate.decode();
      if (w && h) ref.drawImage(plate, x,y,w,h,left,top,w,h);
    }
    const fitted = sample.bodyPatch ? ref.getImageData(0, 0, width, height).data : raw;
    const out = shown.getContext('2d').getImageData(0, 0, width, height).data;
    let inside = 0, outside = 0, protectedChanges = 0, bodyChanges = 0, beltChanges = 0;
    let hash = 2166136261;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const j = 4 * (width * y + x);
        const near = Math.abs(x - sample.center[0]) <= sample.radius && Math.abs(y - sample.center[1]) <= sample.radius;
        if (near) hash = Math.imul(hash ^ (out[j] + 3 * out[j+1] + 7 * out[j+2]), 16777619);
        const originalDiff = Math.max(Math.abs(raw[j]-out[j]), Math.abs(raw[j+1]-out[j+1]), Math.abs(raw[j+2]-out[j+2]));
        if (originalDiff >= 10 && sample.preserved && Math.abs(x - sample.preserved[0]) <= 2 && Math.abs(y - sample.preserved[1]) <= 2) protectedChanges++;
        const differ = Math.max(Math.abs(fitted[j]-out[j]), Math.abs(fitted[j+1]-out[j+1]), Math.abs(fitted[j+2]-out[j+2]));
        const panel = sample.beltPanel;
        if (panel && x >= panel[0] && x <= panel[2] && y >= panel[1] && y <= panel[3] && differ >= 10) {
          // Only blue cloth darkening inside the measured belt end is allowed.
          const blue = fitted[j+2];
          if (blue > fitted[j] + 30 && blue > fitted[j+1] + 15 && blue > out[j+2]) {
            if (Math.max(out[j], out[j+1], out[j+2]) < 35) beltChanges++;
            continue;
          }
        }
        if (!near && originalDiff >= 10) bodyChanges++;
        if (differ < 10) continue;
        if (near) inside++; else outside++;
      }
    }
    return { inside, outside, protectedChanges, bodyChanges, beltChanges, hash: hash >>> 0 };
  }, { center, radius, poster, preserved, bodyPatch, beltPanel });
  if (beltPanel) assert.ok(result.beltChanges >= 40, 'The visible blue belt end carries a black rank panel');
  if (bodyPatch) assert.ok(result.bodyChanges > 50, 'The selected body visibly changes its fitted region');
  assert.equal(result.outside, 0, `${face} frame ${frame} changed pixels outside the registered head and body`);
  assert.equal(result.protectedChanges, 0, 'The sampled opponent pixels retain their source colors');
  if (hidden) assert.equal(result.inside, 0, 'A fully occluded player leaves the source untouched');
  else assert.ok(result.inside >= 90, `${face} frame ${frame} must change the actual head; measured ${result.inside} pixels`);
  return result.hash;
}

export async function seekPausedFrame(stage, frame, fps) {
  // Arena deliberately omits the study scrubber. A paused HTML video still
  // allows exact, decoded single-frame inspection in either mode.
  const video = stage.locator('video');
  await video.evaluate(async (el, { frame, fps }) => {
    el.pause();
    const done = new Promise(resolve => el.addEventListener('seeked', resolve, { once: true }));
    el.currentTime = (frame + 0.5) / fps;
    await done;
  }, { frame, fps });
  await stage.locator(`canvas.technique-face-canvas[data-frame="${frame}"]:visible`).waitFor();
}
