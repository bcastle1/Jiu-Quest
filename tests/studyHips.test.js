import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };

const load = file => gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));

// The thin hem and the two inside seams used to jump between thighs
// across a single edge. Check actual stretch through turns and high kicks.
for (const item of ['jacket', 'pants']) {
  test('the ' + item + ' fabric blends continuously over the hips in both roles and all stances', () => {
    const mesh = load(assets[item]);
    const count = mesh.readUInt32LE(0);
    const vertices = new Map(), edges = [];
    for (let i = 0; i < count; i++) {
      const at = 8 + i * 52;
      const x = mesh.readFloatLE(at), y = mesh.readFloatLE(at + 4), z = mesh.readFloatLE(at + 8);
      if (z < 67 || z > 96) continue;
      const joints = [], weights = [];
      for (let k = 0; k < 4; k++) {
        const w = mesh.readFloatLE(at + 36 + k * 4);
        if (!w) continue;
        const joint = mesh.readUInt16LE(at + 28 + k * 2);
        assert.ok([1, 2, 55, 60].includes(joint) && w > 0);
        joints.push(joint * 12);
        weights.push(w);
      }
      assert.ok(Math.abs(weights.reduce((a, b) => a + b, 0) - 1) < 1e-5);
      vertices.set(i, { x, y, z, joints, weights, px: 0, py: 0, pz: 0 });
    }
    for (let i = 8 + count * 52; i < mesh.length; i += 12) {
      for (let k = 0; k < 3; k++) {
        const a = vertices.get(mesh.readUInt32LE(i + k * 4));
        const b = vertices.get(mesh.readUInt32LE(i + ((k + 1) % 3) * 4));
        if (!a || !b) continue;
        const length = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        edges.push({ a, b, limit: (3.25 * length) ** 2 });
      }
    }
    assert.ok(edges.length > 1000);
    function check(name, data, start, stride) {
      const pose = new Float32Array(data.buffer, data.byteOffset + start, (data.length - start) / 4);
      for (let f = 0; f < pose.length / (stride * 12); f++) {
        for (let role = 0; role < (stride === 134 ? 2 : 1); role++) {
          const base = (f * stride + role * 65) * 12;
          for (const v of vertices.values()) {
            v.px = v.py = v.pz = 0;
            for (let k = 0; k < v.joints.length; k++) {
              const j = base + v.joints[k], w = v.weights[k];
              v.px += w * (pose[j] * v.x + pose[j+1] * v.y + pose[j+2] * v.z + pose[j+3]);
              v.py += w * (pose[j+4] * v.x + pose[j+5] * v.y + pose[j+6] * v.z + pose[j+7]);
              v.pz += w * (pose[j+8] * v.x + pose[j+9] * v.y + pose[j+10] * v.z + pose[j+11]);
            }
          }
          for (const { a, b, limit } of edges) {
            const d2 = (a.px - b.px) ** 2 + (a.py - b.py) ** 2 + (a.pz - b.pz) ** 2;
            if (!(d2 <= limit)) assert.fail(`${name} frame ${f}, role ${role} stretches a ${item} edge at the hips`);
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
