import assert from 'node:assert/strict';
import test from 'node:test';
import release from './fixtures/rotoedgeRelease.json' with { type: 'json' };
import profiles from './fixtures/rotoedgeSupport.json' with { type: 'json' };
import { load, mesh } from './helpers/studySurface.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

// RotoEdge on the paired rig, before the gi and contact passes. Each record
// gives inclusive start/end frames and height in tenths of a cm, rounded up.
// Constant intervals have one value. Never reproduce a below-floor position.
const shapes = new Map();
function support(id) {
  const side = id[1] === 'L' ? 1 : -1;
  const key = id.slice(1);
  if (!shapes.has(key)) {
    const region = id.endsWith('knee')
      ? mesh('pants', { select: (x, y, z) => x * side > 0 && z > 38 && z < 65 })
      : id.endsWith('heel')
        ? mesh('body', { select: (x, y, z) => x * side > 0 && z < 9 && y < -38 })
        : mesh('body', { select: (x, y, z) => x * side > 0 && z > -15 && z < 25 });
    shapes.set(key, region);
  }
  return shapes.get(key);
}

// Arena-only strikes use a boxing step and a separate breakfall. The kick
// reaction starts on frame 35 of the breakfall, after the punching arm exits.
const strikes = {
  'right-rib-punch': { fall: false, start: 0, frames: 77 },
  'right-rib-knockdown': { fall: true, start: 0, frames: 73 },
  'strike-knockdown': { fall: true, start: 35, frames: 38 },
};

test('RotoEdge and Arena support checks cover the full paired library', () => {
  const all = Object.keys(assets).filter(k => k.startsWith('take-')).map(k => k.slice(5));
  assert.deepEqual([...Object.keys(profiles), ...Object.keys(strikes)].sort(), all.sort());
});

// Sole clearances in mm on the boxing rig, including the airborne frames.
// Pivoting the rear heel plants the toes a little deeper in the mat.
const approach = {
  ALfoot: [6, [9, 23, 41, 53, 54, 41, 23, 9]],
  ARfoot: [15, [10, 28, 47, 56, 47, 28, 10, 2, 2, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]],
  BLfoot: [5, [7, 17, 29, 35, 35, 29, 17, 7]],
  BRfoot: [14, [9, 24, 37, 37, 24, 9]],
};
const reset = {
  ALfoot: [50, [7, 17, 32, 45, 52, 52, 45, 32, 17, 7]],
  ARfoot: [40, [8, 20, 36, 50, 56, 50, 36, 20, 8]],
  BLfoot: [43, [7, 17, 29, 37, 37, 29, 17, 7]],
  BRfoot: [34, [7, 17, 29, 38, 38, 29, 17, 7]],
};
const follow = {
  ALfoot: [51, [5, 11, 19, 26, 28, 26, 19, 11, 5]],
  ARfoot: [41, [6, 13, 21, 27, 27, 21, 13, 6]],
  BLfoot: [30, [3, 2, 2, 2, 3, 3, 4, 4, 4, 4, 4]],
  BRfoot: [30, [3, 3, 3, 4, 7, 13, 12, 10, 8, 7, 7]],
};
const smooth = (f, start, end) => {
  const t = Math.max(0, Math.min(1, (f - start) / (end - start)));
  return t*t*(3 - 2*t);
};

function strikeHeights(slug, frames) {
  const buf = load('take-' + slug), count = buf.readUInt32LE(8);
  if (frames) assert.equal(count, frames);
  const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
  return (frame, id) => {
    assert.ok(frame >= 0 && frame < count);
    const region = support(id);
    region.skin(pose.subarray((frame * 134 + (id[0] === 'A' ? 0 : 65)) * 12));
    return region.refit(region.root).min.z + 3;
  };
}

for (const [slug, { fall, start, frames }] of Object.entries(strikes)) {
  test(slug + ' keeps the planted foot down and follows each lift and landing', () => {
    const measure = strikeHeights(slug, frames);
    const source = fall && strikeHeights('double-ankle-sweep');
    for (let i = 0; i < frames; i++) {
      const f = i + start;
      for (const id of ['ALfoot', 'ARfoot', 'BLfoot', 'BRfoot', 'BLknee', 'BRknee', 'BLheel', 'BRheel']) {
        const z = measure(i, id);
        const label = slug + ' ' + id + ' frame ' + i + ', height ' + z.toFixed(3) + ' cm';
        assert.ok(z >= 0, label);
        if (fall && id[0] === 'B' && f >= 41) {
          // Once blended into the original breakfall, the body rises back
          // to its recorded height as the hips meet the mat.
          const ref = source(f + 19, id) - 2.15 * (1 - smooth(f, 46, 51));
          assert.ok(Math.abs(z - ref) < .15, label);
        } else if (id.endsWith('foot')) {
          const [enter, inStep] = approach[id];
          const [leave, outStep] = (fall ? follow : reset)[id];
          const expected = inStep[f - enter] ?? outStep[f - leave] ?? 3;
          assert.ok(Math.abs(z - expected / 10) < .15, label);
        }
      }
    }
  });
}

for (const [slug, parts] of Object.entries(profiles)) {
  test(slug + ' follows the source knee and foot heights through each plant', () => {
    const buf = load('take-' + slug);
    const count = buf.readUInt32LE(8);
    const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
    for (const [id, windows] of Object.entries(parts)) {
      const region = support(id);
      for (const [start, end, heights] of windows) {
        assert.ok(start >= 0 && end >= start && end < count);
        if (Array.isArray(heights)) assert.equal(heights.length, end - start + 1);
        for (let f = start; f <= end; f++) {
          const shift = id[0] === 'A' ? 0 : 65;
          region.skin(pose.subarray((f * 134 + shift) * 12));
          const ref = (Array.isArray(heights) ? heights[f - start] : heights) / 10;
          // The visible mat is at -3 cm. Allow for gi thickness and the
          // different proportions of the dressed fighters.
          const z = region.refit(region.root).min.z;
          assert.ok(z >= -3 && z <= ref + 2.001,
            slug + ' ' + id + ' frame ' + f + ' is ' + (z - ref).toFixed(2) + ' cm above source');
        }
      }
    }
  });
}

// Delivered motion mapped onto the study rig, measured in mm above the mat.
// Include the airborne frames so a delayed crossover cannot pass a floor test.
for (const [slug, { first, last, ...tracks }] of Object.entries(release)) {
  test(slug + ' follows the RotoEdge heel path on every frame of the transfer', () => {
    const buf = load('take-' + slug);
    const count = buf.readUInt32LE(8);
    const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
    for (const [id, mm] of Object.entries(tracks)) {
      const region = support(id);
      assert.equal(mm.length, last - first + 1);
      for (let f = first; f <= last; f++) {
        region.skin(pose.subarray(f * 134 * 12));
        const height = region.refit(region.root).min.z + 3;
        assert.ok(Math.abs(height - mm[f - first] / 10) < .15, slug + ' ' + id + ' frame ' + f);
      }
    }
  });
}

test('the mounted armbar passes the left foot under the right on the source frames', () => {
  const buf = load('take-straight-armlock-mount');
  const count = buf.readUInt32LE(8);
  const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
  const point = (f, bone, x, y, z) => [0, 4, 8].map(row => {
    const j = (f * 134 + bone) * 12 + row;
    return pose[j] * x + pose[j+1] * y + pose[j+2] * z + pose[j+3];
  });
  const gaps = [];
  for (let f = 302; f < count; f++) {
    const left = point(f, 57, 11.43051, -41.45003, 5.64683);
    const right = point(f, 62, -11.43051, -41.45003, 5.64683);
    const a = point(f, 55, 11.43, -36.30, 94.12);
    const b = point(f, 60, -11.43, -36.30, 94.12);
    const offset = left.map((x, i) => x - right[i]);
    gaps.push(Math.hypot(...offset));
    assert.equal(offset[2] < 0, f >= 307, 'right ankle above left at ' + f);
    const across = offset[0] * (a[0] - b[0]) + offset[1] * (a[1] - b[1]);
    assert.equal(across < 0, f >= 312, 'ankles crossed at ' + f);
  }
  assert.equal(302 + gaps.indexOf(Math.min(...gaps)), 310);
  assert.ok(Math.abs(gaps[8] - 18.0) < 1 && Math.abs(gaps.at(-1) - 42.3) < 1);
});
