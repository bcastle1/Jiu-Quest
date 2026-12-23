import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };

const load = file => gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
const jacket = load(assets.jacket);
const span = values => Math.max(...values) - Math.min(...values);

// The bind pose extends along X. Exclude the flared jacket hem below the sleeve.
function section(at) {
  const points = [];
  for (let p = 8; p < 8 + jacket.readUInt32LE(0) * 52; p += 52) {
    const x = jacket.readFloatLE(p), y = jacket.readFloatLE(p + 4), z = jacket.readFloatLE(p + 8);
    if (Math.abs(x - at) <= 1 && z > 120) points.push({ x, y, z, p });
  }
  assert.ok(points.length > 50, 'incomplete sleeve section at ' + at);
  return points;
}

// Average across directions so a single fabric fold or an oval section
// rotated around the arm cannot decide the comparison.
function diameter(points) {
  let sum = 0;
  for (let i = 0; i < 18; i++) {
    const angle = i * Math.PI / 18;
    sum += span(points.map(({ y, z }) => y * Math.cos(angle) + z * Math.sin(angle)));
  }
  return sum / 18;
}

// Measure perpendicular to each posed section's axis in the side view (YZ).
function sideWidth(points, pose, joint) {
  const dy = pose[joint * 12 + 4], dz = pose[joint * 12 + 8];
  return span(points.map(({ x, y, z, p }) => {
    let u = 0, v = 0;
    for (let k = 0; k < 4; k++) {
      const j = jacket.readUInt16LE(p + 28 + k * 2) * 12;
      const w = jacket.readFloatLE(p + 36 + k * 4);
      u += w * (pose[j+4] * x + pose[j+5] * y + pose[j+6] * z + pose[j+7]);
      v += w * (pose[j+8] * x + pose[j+9] * y + pose[j+10] * z + pose[j+11]);
    }
    return u * dz - v * dy;
  })) / Math.hypot(dy, dz);
}

for (const [side, sign, arm, bend] of [['left', 1, 6, 16], ['right', -1, 30, 40]]) {
  const shoulder = section(sign * 24.5), biceps = section(sign * 32), elbow = section(sign * 46.3);
  test(side + ' shoulder and biceps are slightly fuller than the elbow', () => {
    const joint = diameter(elbow);
    for (const [name, points] of Object.entries({ shoulder, biceps })) {
      const width = diameter(points);
      assert.ok(width > joint && width < joint * 1.12 && width >= 16.3 && width <= 17.8,
        `${name} ${width.toFixed(2)} cm, elbow ${joint.toFixed(2)} cm`);
    }
  });

  test(side + ' gi drapes over the upper arm and folds at the shoulder and elbow', () => {
    const shoulderSlopes = [], elbowSlopes = [], radii = [];
    for (let p = 8; p < 8 + jacket.readUInt32LE(0) * 52; p += 52) {
      const x = sign * jacket.readFloatLE(p);
      const y = jacket.readFloatLE(p + 4) + 39.25, z = jacket.readFloatLE(p + 8) - 141.8;
      const nx = sign * jacket.readFloatLE(p + 12);
      const ny = jacket.readFloatLE(p + 16), nz = jacket.readFloatLE(p + 20);
      // Sample both visible flanks of the sleeve, excluding the lining.
      if (x < 20 || x > 49 || z < -13 || Math.abs(y) > 5 || y*ny + z*nz < 3) continue;
      assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < .001, 'invalid sleeve normal');
      if (x <= 30) shoulderSlopes.push(nx);
      if (x >= 37) elbowSlopes.push(nx);
      if (x >= 32 && x < 37) radii.push(Math.hypot(y, z));
    }
    // Check a spread of opposing slopes. A simple taper or a single
    // sharp edge should not count as gathered fabric.
    for (const slopes of [shoulderSlopes, elbowSlopes]) {
      slopes.sort((a, b) => a - b);
      const k = Math.floor(slopes.length * .05);
      assert.ok(slopes.length > 80 && slopes[k] < -.15 && slopes.at(-1-k) > .30);
    }
    radii.sort((a, b) => a - b);
    const radius = radii[Math.floor(radii.length / 2)];
    assert.ok(radius > 8.4 && radius < 9, 'room above the bend without a ballooned sleeve');
  });

  test(side + ' upper sleeve keeps its width through all guards and the greeting', () => {
    for (const [id, file] of Object.entries(stances.files)) {
      const bytes = load(file);
      const frames = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
      for (let i = 0; i < frames.length; i += 67 * 12) {
        const pose = frames.subarray(i, i + 67 * 12);
        const upper = Math.min(sideWidth(shoulder, pose, arm), sideWidth(biceps, pose, arm));
        const joint = sideWidth(elbow, pose, bend);
        assert.ok(upper > joint, `${id} frame ${i / (67 * 12)} upper ${upper.toFixed(2)} cm, elbow ${joint.toFixed(2)} cm`);
      }
    }
  });
}
