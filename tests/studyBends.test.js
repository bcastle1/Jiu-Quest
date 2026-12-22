import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };

const load = file => gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
const jacket = load(assets.jacket);
const pants = load(assets.pants);
const bends = [
  { mesh: jacket, pivot: [46.301, -40, 142.547], chain: [6, 12, 16, 20, 7] },
  { mesh: jacket, pivot: [-46.301, -40, 142.547], chain: [30, 36, 40, 44, 31] },
  { mesh: pants, pivot: [11.4305, -36.31, 51.2368], chain: [55, 24, 28, 59, 56] },
  { mesh: pants, pivot: [-11.4305, -36.31, 51.2368], chain: [60, 48, 52, 64, 61] },
];

// Verify the published cloth in motion. At high wrist roll, two-bone
// skinning can nearly close the sleeve even though every weight sums to one.
for (const { mesh, pivot, chain } of bends) {
  const knee = mesh === pants;
  const side = pivot[0] > 0 ? 'left' : 'right';
  test(side + (knee ? ' knee' : ' sleeve') + ' keeps its cross-section through techniques and stances', () => {
    const band = [];
    for (let i = 0; i < mesh.readUInt32LE(0); i++) {
      const offset = 8 + i * 52;
      const x = mesh.readFloatLE(offset);
      const y = mesh.readFloatLE(offset + 4), z = mesh.readFloatLE(offset + 8);
      const distance = knee ? Math.abs(z - pivot[2]) : Math.abs(x - pivot[0]);
      if (knee ? x * pivot[0] <= 0 || distance > 14.4 : distance > 9.8) continue;
      const joints = [], weights = [];
      for (let k = 0; k < 4; k++) {
        const joint = mesh.readUInt16LE(offset + 28 + k * 2);
        const weight = mesh.readFloatLE(offset + 36 + k * 4);
        if (!weight) continue;
        assert.ok(chain.includes(joint) && weight > 0);
        joints.push(joint * 12);
        weights.push(weight);
      }
      assert.ok(Math.abs(weights.reduce((a, b) => a + b, 0) - 1) < 1e-5);
      const radius = distance < (knee ? 1.8 : 1.2) ? Math.hypot(x - pivot[0], y - pivot[1], z - pivot[2]) : 0;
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
          // Average the recorded elbow positions. For knees, measure the
          // cross-section about the fitted center after mat and wrist contact.
          function center(axis) {
            if (knee) {
              const c = start + chain[2] * 12 + axis;
              return pose[c] * pivot[0] + pose[c+1] * pivot[1] + pose[c+2] * pivot[2] + pose[c+3];
            }
            const a = start + chain[0] * 12 + axis;
            const b = start + chain[4] * 12 + axis;
            return ((pose[a] + pose[b]) * pivot[0] + (pose[a+1] + pose[b+1]) * pivot[1] +
              (pose[a+2] + pose[b+2]) * pivot[2] + pose[a+3] + pose[b+3]) / 2;
          }
          const cx = center(0), cy = center(4), cz = center(8);
          // The mounted sequence presses the entire upper shin into the
          // mat. Its original knee reached -11.63 cm. Bound that pose too.
          const mount = knee && name === 'take-straight-armlock-mount' && actor === 0;
          const floor = mount ? -11.1 : -2.6;
          if (mount && side === 'left' && f < 4) {
            const wrist = start + 8 * 12;
            const hand = j => pose[j]*70.64873 - pose[j+1]*39.24 + pose[j+2]*142.54689 + pose[j+3];
            assert.ok(Math.hypot(cx-hand(wrist), cy-hand(wrist+4), cz-hand(wrist+8)) > 12.5,
              'the planted wrist stays clear of the trousers');
          }
          const sleeveLimit = name === 'take-standing-headlock-defense' && !actor && side === 'left' &&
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
            if (!(pz > floor)) assert.fail(`${name} frame ${f}, actor ${actor} reaches mat at ${pz}`);
            if (radius) {
              // Allow folds at the back of the knee, keep the kneecap round.
              const limit = knee ? (y > pivot[1] + 3.5 ? .90 : .57) : sleeveLimit;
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
