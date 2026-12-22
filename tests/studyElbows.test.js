import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };

const load = file => gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
const jacket = load(assets.jacket);
const arms = [
  { pivot: [46.301, -40, 142.547], chain: [6, 12, 16, 20, 7] },
  { pivot: [-46.301, -40, 142.547], chain: [30, 36, 40, 44, 31] },
];

// Verify the published cloth in motion. At high wrist roll, two-bone
// skinning can nearly close the sleeve even though every weight sums to one.
for (const { pivot, chain } of arms) {
  const side = pivot[0] > 0 ? 'left' : 'right';
  test(side + ' sleeve keeps its cross-section through techniques and stances', () => {
    const band = [];
    for (let i = 0; i < jacket.readUInt32LE(0); i++) {
      const offset = 8 + i * 52;
      const x = jacket.readFloatLE(offset);
      if (Math.abs(x - pivot[0]) > 9.8) continue;
      const y = jacket.readFloatLE(offset + 4), z = jacket.readFloatLE(offset + 8);
      const joints = [], weights = [];
      for (let k = 0; k < 4; k++) {
        const joint = jacket.readUInt16LE(offset + 28 + k * 2);
        const weight = jacket.readFloatLE(offset + 36 + k * 4);
        if (!weight) continue;
        assert.ok(chain.includes(joint) && weight > 0);
        joints.push(joint * 12);
        weights.push(weight);
      }
      assert.ok(Math.abs(weights.reduce((a, b) => a + b, 0) - 1) < 1e-5);
      const radius = Math.abs(x - pivot[0]) < 1.2 ? Math.hypot(x - pivot[0], y - pivot[1], z - pivot[2]) : 0;
      band.push({ x, y, z, radius, joints, weights });
    }
    assert.ok(band.filter(v => v.radius).length > 80);

    function check(name, data, offset, stride) {
      const pose = new Float32Array(data.buffer, data.byteOffset + offset, (data.length - offset) / 4);
      const frames = pose.length / (stride * 12);
      assert.ok(Number.isInteger(frames) && frames >= 24);
      for (let f = 0; f < frames; f++) {
        for (let actor = 0; actor < (stride === 134 ? 2 : 1); actor++) {
          const start = (f * stride + actor * 65) * 12;
          // Average the two independently recorded elbow positions.
          function center(axis) {
            const a = start + chain[0] * 12 + axis;
            const b = start + chain[4] * 12 + axis;
            return ((pose[a] + pose[b]) * pivot[0] + (pose[a+1] + pose[b+1]) * pivot[1] +
              (pose[a+2] + pose[b+2]) * pivot[2] + pose[a+3] + pose[b+3]) / 2;
          }
          const cx = center(0), cy = center(4), cz = center(8);
          const limit = name === 'take-standing-headlock-defense' && !actor && side === 'left' &&
            f >= 7 && f <= 24 ? .90 : .75;
          for (const { x, y, z, radius, joints, weights } of band) {
            let px = 0, py = 0, pz = 0;
            for (let i = 0; i < joints.length; i++) {
              const j = start + joints[i], w = weights[i];
              pz += w * (pose[j+8] * x + pose[j+9] * y + pose[j+10] * z + pose[j+11]);
              if (!radius) continue;
              px += w * (pose[j] * x + pose[j+1] * y + pose[j+2] * z + pose[j+3]);
              py += w * (pose[j+4] * x + pose[j+5] * y + pose[j+6] * z + pose[j+7]);
            }
            if (!(pz > -2.6)) assert.fail(`${name} frame ${f}, actor ${actor} reaches mat at ${pz}`);
            if (radius) {
              const ratio = Math.hypot(px - cx, py - cy, pz - cz) / radius;
              if (!(ratio > limit && ratio < 1.25)) assert.fail(`${name} frame ${f}, actor ${actor} radius ratio ${ratio}`);
            }
          }
        }
      }
    }
    for (const [name, file] of Object.entries(assets)) {
      if (!name.startsWith('take-')) continue;
      const data = load(file);
      check(name, data, 104 + 16 * data.readUInt32LE(8), 134);
    }
    for (const [name, file] of Object.entries(stances.files)) check(name, load(file), 0, 67);
  });
}
