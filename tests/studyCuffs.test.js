import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Ray, Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

// Use the same 52-byte vertices and indexed triangles as the two players.
// In local centimetres, z runs from the wrist or ankle toward the elbow or knee.
function section(id, arm, side) {
  const data = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets[id], import.meta.url)));
  const points = Array.from({ length: data.readUInt32LE(0) }, (_, i) => {
    const p = 8 + i * 52;
    const x = data.readFloatLE(p), y = data.readFloatLE(p + 4), z = data.readFloatLE(p + 8);
    const point = arm
      ? new Vector3(z - 142.547, y + 39.24, 70.649 - side * x)
      : new Vector3(x - side * 11.431, y + 41.45, z - 5.647);
    return { point, joint: data.readUInt16LE(p + 28), weight: data.readFloatLE(p + 36) };
  });
  const near = ({ point: p }) => p.z >= 0 && p.z < 20 && Math.hypot(p.x, p.y) < 11;
  const triangles = [];
  for (let i = 8 + 52 * points.length; i < data.length; i += 12) {
    const tri = [0, 4, 8].map(offset => points[data.readUInt32LE(i + offset)]);
    if (tri.some(near)) triangles.push(tri.map(v => v.point));
  }
  return { vertices: points.filter(near), triangles };
}

function radii(triangles, ray) {
  const hit = new Vector3();
  const distances = [];
  for (const [a, b, c] of triangles) {
    if (ray.intersectTriangle(a, b, c, false, hit)) distances.push(Math.hypot(hit.x, hit.y));
  }
  return distances;
}

for (const [name, arm, side, bone] of [
  ['left sleeve', true, 1, 7], ['right sleeve', true, -1, 31],
  ['left pant leg', false, 1, 56], ['right pant leg', false, -1, 61],
]) {
  test(name + ' follows the limb and covers the skin edge inside the lining', () => {
    const cloth = section(arm ? 'jacket' : 'pants', arm, side);
    const skin = section('body', arm, side);
    const hem = Math.min(...cloth.vertices.map(v => v.point.z));
    assert.ok(arm ? hem > 4 && hem < 6 : hem > 8 && hem < 11, 'hem position');
    for (const { point, joint, weight } of cloth.vertices) {
      if (point.z > hem + 6) continue;
      assert.ok(joint === bone && weight > .99, 'cuff pulled by a distal joint');
      if (point.z < hem + 1) {
        const radius = Math.hypot(point.x, point.y);
        assert.ok(arm ? radius > 4.5 && radius < 6.5 : radius > 6 && radius < 8, 'hem radius');
      }
    }

    // Sample around the whole limb. There should be space at the opening,
    // then a continuous skin surface reaching past the inward fold.
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12;
      const ray = new Ray(new Vector3(), new Vector3(Math.cos(angle), Math.sin(angle), 0));
      let overlap = false;
      for (let offset = 6; hem + offset > (arm ? 0 : 3); offset -= .25) {
        ray.origin.z = hem + offset;
        const body = Math.max(...radii(skin.triangles, ray));
        assert.ok(body > 1, `missing skin at ${ray.origin.z} cm, angle ${angle}`);
        if (offset < 1) continue;
        const fabric = radii(cloth.triangles, ray);
        assert.ok(Math.max(...fabric) > body, 'skin through outer cloth');
        if (offset === 1) assert.ok(Math.min(...fabric) > body, 'pinched opening');
        if (Math.min(...fabric) < body) overlap = true;
      }
      assert.ok(overlap, `open seam behind the hem at angle ${angle}`);
    }
  });
}
