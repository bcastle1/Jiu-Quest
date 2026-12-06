// Compare the displayed composite with the browser's own decoded frame. The
// reference boxes were measured on the original movie independently of runtime tracking.
import assert from 'node:assert/strict';

export async function assertPlayerPixels(stage, { face, frame, center, radius, poster = false, hidden = false, preserved }) {
  const canvas = stage.locator(`canvas.technique-face-canvas[data-face="${face}"][data-frame="${frame}"]:visible`);
  await canvas.waitFor();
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
    const out = shown.getContext('2d').getImageData(0, 0, width, height).data;
    let inside = 0, outside = 0, protectedChanges = 0;
    let hash = 2166136261;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const j = 4 * (width * y + x);
        const near = Math.abs(x - sample.center[0]) <= sample.radius && Math.abs(y - sample.center[1]) <= sample.radius;
        if (near) hash = Math.imul(hash ^ (out[j] + 3 * out[j+1] + 7 * out[j+2]), 16777619);
        const differ = Math.max(Math.abs(raw[j] - out[j]), Math.abs(raw[j+1] - out[j+1]), Math.abs(raw[j+2] - out[j+2]));
        if (differ < 10) continue;
        if (near) inside++; else outside++;
        if (sample.preserved && Math.abs(x - sample.preserved[0]) <= 2 && Math.abs(y - sample.preserved[1]) <= 2) protectedChanges++;
      }
    }
    return { inside, outside, protectedChanges, hash: hash >>> 0 };
  }, { center, radius, poster, preserved });
  assert.equal(result.outside, 0, `${face} frame ${frame} changed pixels beyond the white player's head`);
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
