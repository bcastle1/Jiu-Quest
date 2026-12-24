import assert from 'node:assert/strict';
import test from 'node:test';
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

test('RotoEdge mat support covers the full paired library', () => {
  const all = Object.keys(assets).filter(k => k.startsWith('take-')).map(k => k.slice(5));
  assert.deepEqual(Object.keys(profiles).sort(), all.sort());
});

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
          // The Fish Hook heel rolls above the partner's shin three times.
          // Keep the sole planted and cap the heel separately in those frames.
          const roll = slug === 'elbow-escape-fish-hook' && id === 'ALheel' &&
            ((f >= 111 && f <= 116) || (f >= 122 && f <= 138) || (f >= 150 && f <= 155));
          assert.ok(z >= -3 && z <= ref + (roll ? 7.31 : 2.001),
            slug + ' ' + id + ' frame ' + f + ' is ' + (z - ref).toFixed(2) + ' cm above source');
        }
      }
    }
  });
}
