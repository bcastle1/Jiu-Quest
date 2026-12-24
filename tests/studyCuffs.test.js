import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Matrix3, Ray, Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };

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
        assert.ok(arm ? radius > 4.5 && radius < 6.5 : radius > 7.6 && radius < 9.9, 'hem radius');
      }
    }

    // Sample around the whole limb. There should be space at the opening,
    // then a continuous skin surface reaching past the inward fold.
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12;
      const ray = new Ray(new Vector3(), new Vector3(Math.cos(angle), Math.sin(angle), 0));
      // Follow the local rim. The trouser front is cut higher over the instep.
      let edge = hem;
      if (!arm) {
        for (; edge < hem + 2; edge += .05) {
          ray.origin.z = edge;
          if (radii(cloth.triangles, ray).length) break;
        }
        assert.ok(edge < hem + 2, 'gap in the trouser hem');
      }
      let overlap = false;
      for (let offset = 6; edge + offset > (arm ? 0 : 3); offset -= .25) {
        ray.origin.z = edge + offset;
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

// The transition used to be checked only in the bind pose. Look at the
// skin crossing the join in motion, including both ends of every short edge.
const fileBytes = file => gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
const skin = fileBytes(assets.body);
for (const [joint, side] of [[8,1], [32,-1], [57,1], [62,-1]]) {
  const arm = joint < 55;
  const label = (side === 1 ? 'left ' : 'right ') + (arm ? 'wrist' : 'ankle');
  test(label + ' retains width and blends into the cuff in every take and stance', () => {
    const cut = arm ? .32 : 3.4;
    const vertices = new Map(), active = new Set(), ring = new Set(), edges = [];
    const count = skin.readUInt32LE(0);
    for (let i = 0; i < count; i++) {
      const p = 8 + i * 52;
      const x = skin.readFloatLE(p), y = skin.readFloatLE(p+4), z = skin.readFloatLE(p+8);
      const d = arm ? 70.649 - side*x : z - 5.647;
      if (d < cut-1.5 || d > cut+6 || (!arm && side*x <= 0)) continue;
      const links = [];
      for (let k = 0; k < 4; k++) {
        const bone = skin.readUInt16LE(p+28+2*k), w = skin.readFloatLE(p+36+4*k);
        if (w) links.push({ offset:12*bone, w });
      }
      vertices.set(i, { x,y,z,d,links, point:new Vector3() });
    }
    for (let i = 8 + 52*count; i < skin.length; i += 12) {
      for (let k = 0; k < 3; k++) {
        const a = vertices.get(skin.readUInt32LE(i+4*k));
        const b = vertices.get(skin.readUInt32LE(i+4*((k+1)%3)));
        if (!a || !b || Math.max(a.d,b.d) < cut-.01) continue;
        const len2 = (a.x-b.x)**2 + (a.y-b.y)**2 + (a.z-b.z)**2;
        active.add(a);
        active.add(b);
        edges.push({a,b,len2});
      }
    }
    for (const v of active) {
      if (Math.abs(v.d-cut) < .005) ring.add(v);
      assert.ok(Math.abs(v.links.reduce((sum,l) => sum+l.w,0)-1) < 1e-5);
    }
    assert.ok(ring.size > 35 && edges.length > 400);
    const center = new Vector3();
    function radius2() {
      center.set(0,0,0);
      for (const v of ring) center.add(v.point);
      center.multiplyScalar(1/ring.size);
      let sum = 0;
      for (const v of ring) sum += center.distanceToSquared(v.point);
      return sum / ring.size;
    }
    for (const v of ring) v.point.set(v.x, v.y, v.z);
    const width = radius2();
    function check(name, bytes, offset, stride) {
      const poses = new Float32Array(bytes.buffer, bytes.byteOffset+offset, (bytes.length-offset)/4);
      for (let row = 0; row < poses.length; row += stride*12) {
        for (let actor = 0; actor < (stride === 134 ? 2 : 1); actor++) {
          const base = row + actor*65*12;
          for (const { x,y,z,links,point } of active) {
            point.set(0,0,0);
            for (const { offset,w } of links) {
              const i = base + offset;
              point.x += w*(poses[i]*x + poses[i+1]*y + poses[i+2]*z + poses[i+3]);
              point.y += w*(poses[i+4]*x + poses[i+5]*y + poses[i+6]*z + poses[i+7]);
              point.z += w*(poses[i+8]*x + poses[i+9]*y + poses[i+10]*z + poses[i+11]);
            }
            if (!(point.z > -3)) assert.fail(name + ' ' + label + ' reached the mat');
          }
          const ratio = Math.sqrt(radius2()/width);
          if (!(ratio > .48 && ratio < 1.25)) {
            assert.fail(`${name} frame ${row/(stride*12)} actor ${actor} ${label} width ratio ${ratio}`);
          }
          const transfer = joint === 62 && actor === 0 && name === 'take-triangle-choke' && row >= 144*stride*12;
          const maxStretch = arm ? 2 : transfer ? 1.5 : 1.6;
          for (const {a,b,len2} of edges) {
            if (!(a.point.distanceToSquared(b.point) <= maxStretch**2 * len2 + 1e-8)) {
              assert.fail(`${name} frame ${row/(stride*12)} actor ${actor} ${label} stretches at the join`);
            }
          }
        }
      }
    }
    for (const [name,file] of Object.entries(assets)) if (name.startsWith('take-')) {
      const data = fileBytes(file);
      check(name, data, 104+16*data.readUInt32LE(8), 134);
    }
    for (const [name,file] of Object.entries(stances.files)) check(name,fileBytes(file),0,67);
  });
}

test('Triangle Choke keeps the right shin round through the shoulder transfer and finish', () => {
  const data = fileBytes(assets['take-triangle-choke']);
  const frames = data.readUInt32LE(8), stride = data.readUInt32LE(24);
  const poses = new Float32Array(data.buffer, data.byteOffset + 104 + frames*16, frames*stride*12);
  // The ankle ring can keep its radius while tilting nearly flat along the
  // leg. Divide volume by stretch along the bind shin to measure its section.
  const axis = new Vector3(0, 5.14, 45.59).normalize();
  assert.equal(frames, 257);
  for (let f = 144; f < frames; f++) {
    const p = (f*stride + 61)*12;
    const shin = new Matrix3().set(
      poses[p], poses[p+1], poses[p+2],
      poses[p+4], poses[p+5], poses[p+6],
      poses[p+8], poses[p+9], poses[p+10]);
    const area = shin.determinant() / axis.clone().applyMatrix3(shin).length();
    assert.ok(area > 0.60 && area < 1.2, `frame ${f + 1} right shin area ratio ${area}`);
  }
});
