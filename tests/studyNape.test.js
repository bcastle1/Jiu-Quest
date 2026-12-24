import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

function unpack(key) {
  return gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets[key], import.meta.url)));
}

// Slice the actual triangles down the back of the head. Interpolate each
// endpoint's weighted position so the cut follows the same path as the
// rendered mesh, including when the head and spine rotate independently.
function nape(key) {
  const data = unpack(key);
  const count = data.readUInt32LE(0);
  const edges = 8 + count * 52;
  const points = [];
  const bones = [54, 53, 4];
  for (let i = edges; i < data.length; i += 12) {
    for (let k = 0; k < 3; k++) {
      const a = 8 + 52 * data.readUInt32LE(i + k * 4);
      const b = 8 + 52 * data.readUInt32LE(i + ((k + 1) % 3) * 4);
      const left = data.readFloatLE(a), right = data.readFloatLE(b);
      if (left >= 0 || right < 0) continue;
      const t = left / (left - right);
      const value = offset => (1 - t) * data.readFloatLE(a + offset) + t * data.readFloatLE(b + offset);
      const y = value(4) + 34.44, z = value(8) - 156.977;
      const height = .99958 * z + .028966 * y;
      if (Math.abs(height) >= 6.3 || .99958 * y - .028966 * z > -3.5) continue;
      const coeff = new Float64Array(12);
      for (const [v, amount] of [[a, 1 - t], [b, t]]) {
        for (let slot = 0; slot < 4; slot++) {
          const w = amount * data.readFloatLE(v + 36 + slot * 4);
          if (!w) continue;
          const bone = bones.indexOf(data.readUInt16LE(v + 28 + slot * 2));
          assert.ok(bone >= 0, key + ' unsupported neck joint');
          for (let axis = 0; axis < 3; axis++) coeff[bone * 4 + axis] += w * data.readFloatLE(v + axis * 4);
          coeff[bone * 4 + 3] += w;
        }
      }
      points.push({ height, coeff });
    }
  }
  points.sort((a, b) => a.height - b.height);
  // Merge duplicate intersections from split UVs and vertex hits.
  const cut = points.filter((p, i) => !i || p.height - points[i - 1].height > .01);
  assert.ok(cut[0].height < -5.7 && cut.at(-1).height > 5.7, key + ' missing nape coverage');
  for (let i = 1; i < cut.length; i++) {
    assert.ok(cut[i].height - cut[i - 1].height < .55, key + ' flat strip across the nape');
  }
  return cut.map(p => p.coeff);
}

test('every shaved profile bends smoothly from skull to collar in both roles', () => {
  const profiles = Object.keys(assets).filter(k => k.startsWith('face-')).map(k => [k, nape(k)]);
  const takes = Object.keys(assets).filter(k => k.startsWith('take-'));
  assert.ok(profiles.length >= 19 && takes.length >= 20);
  const basis = new Float64Array(36);
  const coordinate = (v, offset) => {
    let sum = 0;
    for (let j = 0; j < 12; j++) sum += v[j] * basis[offset + j];
    return sum;
  };
  // Adjacent segments may follow a tight curve in deep flexion. A sudden
  // turn of more than 25 degrees at one edge is visible as a corner.
  const limit = Math.cos(25 * Math.PI / 180);
  for (const take of takes) {
    const data = unpack(take);
    const frames = data.readUInt32LE(8);
    for (let f = 0; f < frames; f++) for (const actor of [0, 1]) {
      const start = 104 + frames * 16 + (f * 134 + actor * 65) * 48;
      for (const [j, id] of [54, 53, 4].entries()) {
        for (let k = 0; k < 12; k++) {
          basis[12 * Math.floor(k / 4) + j * 4 + k % 4] = data.readFloatLE(start + id * 48 + k * 4);
        }
      }
      for (const [face, profile] of profiles) {
        let x, y, z, dx, dy, dz;
        for (let i = 0; i < profile.length; i++) {
          const p = profile[i];
          const a = coordinate(p, 0), b = coordinate(p, 12), c = coordinate(p, 24);
          if (i) {
            const u = a - x, v = b - y, w = c - z;
            const length = Math.sqrt(u * u + v * v + w * w);
            if (i > 1 && !((u * dx + v * dy + w * dz) / length > limit)) {
              assert.fail(`${face} corner at sample ${i} in ${take}, frame ${f}, actor ${actor}`);
            }
            dx = u / length;
            dy = v / length;
            dz = w / length;
          }
          x = a;
          y = b;
          z = c;
        }
      }
    }
  }
});
