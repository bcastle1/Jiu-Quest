// Compare the displayed composite with the browser's own decoded frame. The
// reference boxes were measured on the original movie independently of runtime tracking.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import films from '../src/unreal/filmBelts.json' with { type: 'json' };

// Exempt only the exact registered cloth runs from the face comparison.
// Decode the reference independently of the browser's canvas compositor.
export async function clothRuns(name, frame) {
  const film = films[name];
  if (!film) return [];
  const url = new URL(`../public/assets/film-belts/${name}-${film.digest}.gz.bin`, import.meta.url);
  const bytes = gunzipSync(await readFile(url));
  const start = bytes.readUInt32LE(4 * frame), end = bytes.readUInt32LE(4 * (frame + 1));
  assert.ok(start <= end && end <= bytes.length);
  const runs = [];
  for (let i = start; i < end;) {
    const x = bytes.readUInt16LE(i), y = bytes.readUInt16LE(i + 2), count = bytes.readUInt16LE(i + 4);
    runs.push([x, y, count]);
    i += 6 + count;
    assert.ok(i <= end);
  }
  return runs;
}

// The older Leg Hook plate has solid blue garments at the two waists.
// Independently measured windows enclose the visible wraps and hanging ends.
const legHookWindows = {
  0: [[710, 260, 775, 298], [766, 250, 860, 290]],
  48: [[754, 258, 834, 323], [835, 258, 926, 347]],
  90: [[698, 360, 800, 424], [682, 431, 706, 454]],
};

export async function assertPlayerPixels(stage, { face, frame, center, radius, poster = false, hidden = false, preserved, bodyTrack, beltTrack = bodyTrack }) {
  const fit = bodyTrack ? '[data-body-fit="ready"]' : '';
  const canvas = stage.locator(`canvas.technique-face-canvas[data-face="${face}"][data-frame="${frame}"]${fit}:visible`);
  await canvas.waitFor();
  const runs = await clothRuns(beltTrack, frame);
  const windows = beltTrack === 'leg-hook' ? legHookWindows[frame] : null;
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
    const cloth = new Uint8Array(width * height);
    for (const [x, y, count] of sample.runs) cloth.fill(1, y * width + x, y * width + x + count);
    let inside = 0, outside = 0, protectedChanges = 0, bodyChanges = 0;
    let white = 0, brown = 0, panel = 0, edges = 0;
    let hash = 2166136261;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const j = 4 * (width * y + x);
        const near = Math.abs(x - sample.center[0]) <= sample.radius && Math.abs(y - sample.center[1]) <= sample.radius;
        if (near) hash = Math.imul(hash ^ (out[j] + 3 * out[j+1] + 7 * out[j+2]), 16777619);
        const originalDiff = Math.max(Math.abs(raw[j]-out[j]), Math.abs(raw[j+1]-out[j+1]), Math.abs(raw[j+2]-out[j+2]));
        if (originalDiff >= 10 && sample.preserved && Math.abs(x - sample.preserved[0]) <= 2 && Math.abs(y - sample.preserved[1]) <= 2) protectedChanges++;
        const differ = Math.max(Math.abs(fitted[j]-out[j]), Math.abs(fitted[j+1]-out[j+1]), Math.abs(fitted[j+2]-out[j+2]));
        if (cloth[j / 4]) continue;
        if (sample.windows && differ >= 10) {
          const role = sample.windows.findIndex(([l,t,r,b]) => x >= l && x <= r && y >= t && y <= b);
          const blue = fitted[j+2];
          // Weak blue on a mixed boundary must resolve to the white/brown
          // ranks in this fixture or to a neutral shadow on the jacket.
          if (role !== -1 && blue >= fitted[j] + 9 && blue >= fitted[j+1] + 4 && blue <= fitted[j] + 46
              && out[j+2] <= out[j] + 7 && out[j+2] <= out[j+1] + 4) {
            edges++;
            continue;
          }
          if (role !== -1 && blue > fitted[j] + 40 && blue > fitted[j+1] + 20) {
            if (role === 0 && out[j] > 120 && Math.abs(out[j+2] - out[j]) < 18) white++;
            if (role === 1 && out[j] > out[j+1] + 18 && out[j+1] > out[j+2] + 15) brown++;
            if (x >= 835 && x <= 856 && y >= 313 && y <= 340 && Math.max(out[j], out[j+1], out[j+2]) < 35) panel++;
            continue;
          }
        }
        if (!near && originalDiff >= 10) bodyChanges++;
        if (differ < 10) continue;
        if (near) inside++; else outside++;
      }
    }
    return { inside, outside, protectedChanges, bodyChanges, white, brown, panel, edges, hash: hash >>> 0 };
  }, { center, radius, poster, preserved, bodyPatch, runs, windows });
  if (windows) {
    assert.ok(result.edges > 10, 'The original blue fringe is removed at Leg Hook belt boundaries');
    assert.ok(result.white >= 250, 'The player wears the saved white belt');
    assert.ok(result.brown >= (frame === 90 ? 5 : 250), 'The rival wears the saved brown belt');
    if (frame === 48) assert.ok(result.panel >= 20, 'The visible rival belt end carries a black panel');
  }
  if (bodyPatch) assert.ok(result.bodyChanges > 50, 'The selected body visibly changes its fitted region');
  assert.equal(result.outside, 0, `${face} frame ${frame} changed pixels outside the registered head and body`);
  assert.equal(result.protectedChanges, 0, 'The sampled opponent pixels retain their source colors');
  if (hidden) assert.equal(result.inside, 0, 'A fully occluded player leaves the source untouched');
  else assert.ok(result.inside >= 90, `${face} frame ${frame} must change the actual head; measured ${result.inside} pixels`);
  return result.hash;
}

export async function seekPausedFrame(stage, frame, fps) {
  // Academy deliberately omits the study scrubber. A paused HTML video still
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
