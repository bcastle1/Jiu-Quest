import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { unpackGlb } from '../tools/animation_cast_models.mjs';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };

const load = file => gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
const jacket = load(assets.jacket);

function section(bytes, low, high) {
  const rows = [];
  for (let i = 8; i < 8 + 52 * bytes.readUInt32LE(0); i += 52) {
    const z = bytes.readFloatLE(i+8);
    if (z < low || z > high) continue;
    const normal = Math.hypot(...[12,16,20].map(k => bytes.readFloatLE(i+k)));
    assert.ok(Math.abs(normal - 1) < .001);
    rows.push({ x:bytes.readFloatLE(i), y:bytes.readFloatLE(i+4), z,
      joints:[0,1,2,3].map(k => bytes.readUInt16LE(i+28+k*2)*12),
      weights:[0,1,2,3].map(k => bytes.readFloatLE(i+36+k*4)) });
  }
  assert.ok(rows.length > 100, 'incomplete section of gi');
  return rows;
}

// Slice below the armpits in bind space. The waist section is inside the
// double wrap, above the hanging belt ends and the flare of the jacket.
const chest = section(jacket, 128, 131);
const ribs = section(jacket, 119, 121);
const waist = section(jacket, 98, 105.1);
const belt = section(load(assets.belt), 98, 105.1);
const span = (rows, key) => Math.max(...rows.map(v => v[key])) - Math.min(...rows.map(v => v[key]));

test('the gi follows the ribs into the belt and opens over the hips', () => {
  const band = span(belt, 'x'), hip = span(section(jacket, 84, 86), 'x');
  assert.ok(band > 32 && band < 35);
  assert.ok(span(waist, 'x') < band && span(waist, 'x') > band - 2);
  assert.ok(span(waist, 'y') < .94 * span(chest, 'y'));
  assert.ok(span(section(load(assets.pants), 98, 105.1), 'x') < span(waist, 'x'));
  assert.ok(hip > band * 1.2 && hip < band * 1.4);
  assert.ok(span(ribs, 'x') > band * 1.1 && span(chest, 'x') > span(ribs, 'x') * 1.1);
});

// Follow the joint's local axis even when a fighter turns, bows or lies down.
function posedInterval(rows, pose, joint, axis) {
  const i = joint * 12 + axis, dx = pose[i], dy = pose[i+4], dz = pose[i+8];
  let lo = Infinity, hi = -Infinity;
  for (const { x, y, z, joints, weights } of rows) {
    let lateral = 0;
    for (let k = 0; k < 4; k++) {
      if (!weights[k]) continue;
      const j = joints[k];
      const u = pose[j]*x + pose[j+1]*y + pose[j+2]*z + pose[j+3];
      const v = pose[j+4]*x + pose[j+5]*y + pose[j+6]*z + pose[j+7];
      const w = pose[j+8]*x + pose[j+9]*y + pose[j+10]*z + pose[j+11];
      lateral += weights[k] * (u*dx + v*dy + w*dz);
    }
    lo = Math.min(lo, lateral);
    hi = Math.max(hi, lateral);
  }
  const length = Math.hypot(dx, dy, dz);
  return [lo / length, hi / length];
}

function posedWidth(rows, pose, joint, axis = 0) {
  const [lo, hi] = posedInterval(rows, pose, joint, axis);
  return hi - lo;
}

test('both legs retain depth from the upper thigh to the calf through all stances and techniques', () => {
  // A straight rest mesh can pass the taper checks even when blending the
  // thigh and shin across too many rows collapses the raised leg in half.
  const cloth = section(load(assets.pants), 30, 80);
  const bands = [];
  for (const [side, thigh] of [[1, 55], [-1, 60]]) {
    for (const [z, joint, minimum] of [[32, thigh + 1, 14], [59, thigh, 17], [73, thigh, 19]]) {
      const rows = cloth.filter(v => side * v.x > 0 && v.z >= z && v.z < z + 4);
      assert.ok(rows.length > 30);
      bands.push({ rows, joint, z, minimum });
    }
  }
  const takes = Object.entries(assets).filter(([name]) => name.startsWith('take-'));
  assert.ok(takes.length >= 20);
  for (const [name, file] of [...takes, ...Object.entries(stances.files)]) {
    const data = load(file);
    const paired = name.startsWith('take-');
    const offset = paired ? 104 + 16 * data.readUInt32LE(8) : 0;
    const stride = (paired ? 134 : 67) * 12;
    const poses = new Float32Array(data.buffer, data.byteOffset + offset, (data.length - offset) / 4);
    for (let start = 0; start < poses.length; start += stride) {
      for (let role = 0; role < (paired ? 2 : 1); role++) {
        const pose = poses.subarray(start + role * 65 * 12);
        for (const { rows, joint, z, minimum } of bands) {
          const depth = posedWidth(rows, pose, joint, 1);
          assert.ok(depth > minimum, `${name} frame ${start/stride}, role ${role}, joint ${joint} at ${z} cm collapsed to ${depth} cm`);
        }
      }
    }
  }
});

test('the rear jacket hem covers the centre of the seat in a wide mount', () => {
  // The blue front panel used to show between the white trousers here.
  // Compare the two rear edges along the moving pelvis, independent of camera.
  const rear = v => Math.abs(v.x) < 5 && v.y < -43;
  const hem = section(jacket, 78, 86).filter(rear);
  const seat = section(load(assets.pants), 78, 86).filter(rear);
  assert.ok(hem.length > 50 && seat.length > 5);
  const data = load(assets['take-trap-roll-punch-block']);
  const start = data.byteOffset + 104 + 16 * data.readUInt32LE(8);
  for (let frame = 78; frame <= 90; frame++) {
    const pose = new Float32Array(data.buffer, start + (frame * 134 + 65) * 48, 65 * 12);
    const [edge] = posedInterval(hem, pose, 1, 2);
    const [seam] = posedInterval(seat, pose, 1, 2);
    assert.ok(edge < seam, 'exposed seat at frame ' + frame);
  }
});

test('the belt hugs the narrower waist through every starting stance and the bow', () => {
  for (const [name, file] of Object.entries(stances.files)) {
    const bytes = load(file);
    const frames = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
    const stride = 67 * 12;
    for (let i = 0; i < frames.length; i += stride) {
      const pose = frames.subarray(i, i+stride);
      const wrap = posedWidth(belt, pose, 2), width = posedWidth(waist, pose, 2);
      const ratio = wrap / posedWidth(chest, pose, 4);
      assert.ok(wrap > width && wrap - width < 3, name + ' belt fit at ' + i/stride);
      assert.ok(ratio > .78 && ratio < .89, name + ' taper at ' + i/stride);
    }
  }
});

test('the trousers taper below the thigh and fall straight into an open hem', () => {
  const pants = load(assets.pants);
  for (const side of [-1, 1]) {
    const leg = (lo, hi) => section(pants, lo, hi).filter(v => v.x * side > 0);
    const rim = leg(14, 16.9), shin = leg(26, 35), knee = leg(48, 54), thigh = leg(67, 74);
    for (const axis of ['x', 'y']) {
      const hem = span(rim, axis), calf = span(shin, axis);
      assert.ok(hem > 16.5 && hem < 19 && Math.abs(hem - calf) < 2.4);
      assert.ok(span(knee, axis) < .93 * span(thigh, axis));
      assert.ok(calf > 15.5 && calf < span(knee, axis));
    }
  }
});

test('both orbit athletes wear the same jacket, belt and trousers as the Unreal pair', () => {
  const path = new URL('../public/assets/orbit/straight-arm-lock-opening.glb', import.meta.url);
  const { doc, bytes, offset } = unpackGlb(readFileSync(path));
  for (const [name, data] of [['GiJacket', jacket], ['Belt', load(assets.belt)], ['GiPantsMesh', load(assets.pants)]]) {
    for (const role of ['Upper', 'Lower']) {
      const node = doc.nodes.find(n => n.name === role + name);
      const primitive = doc.meshes[node.mesh].primitives[0];
      const index = primitive.attributes.POSITION;
      const accessor = doc.accessors[index], view = doc.bufferViews[accessor.bufferView];
      const start = offset + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
      const vertices = data.readUInt32LE(0);
      if (name === 'Belt') {
        // The study splits the panel edge at export, the orbit at draw time.
        // All corners must still follow the original surface and skeleton.
        const indices = doc.accessors[primitive.indices];
        const first = offset + (doc.bufferViews[indices.bufferView].byteOffset ?? 0) + (indices.byteOffset ?? 0);
        assert.equal(indices.componentType, 5123);
        assert.equal(indices.count, data.readUInt32LE(4));
        const used = new Set();
        for (let corner = 0; corner < indices.count; corner++) {
          const source = bytes.readUInt16LE(first + corner*2);
          const target = data.readUInt32LE(8 + vertices*52 + corner*4);
          used.add(target);
          if (target === source) continue;
          assert.ok(target >= accessor.count && target < vertices);
          const a = 8 + source*52, b = 8 + target*52;
          assert.deepEqual(data.subarray(a, a+24), data.subarray(b, b+24), 'position and normal');
          assert.deepEqual(data.subarray(a+28, a+52), data.subarray(b+28, b+52), 'joints and weights');
          assert.equal(data[a+27], 255);
          assert.equal(data[b+27], 254);
        }
        assert.equal(used.size, vertices);
      } else assert.equal(accessor.count, vertices);
      let checked = 0;
      for (let i = 0; i < accessor.count; i++) {
        const at = 8 + 52*i, height = data.readFloatLE(at+8);
        if (height < (name === 'GiPantsMesh' ? 14 : 83) || height > 105.1) continue;
        for (const [k, axis] of [0,2,1].entries()) {
          const cm = 100 * bytes.readFloatLE(start + i*(view.byteStride ?? 12) + axis*4);
          assert.ok(Math.abs(cm - data.readFloatLE(at + k*4)) < .001, role + name + ' at ' + i);
        }
        checked++;
      }
      assert.ok(checked > 500, name + ' fit missing');
    }
  }
});

test('the first back fold clears the top of the belt when the fighter bends', () => {
  // In the shared rest pose the double wrap is elliptical around y=-34.
  // Include the next row of jacket vertices above the rim. A forward bend
  // pulls this row down onto the band in Guillotine Defense.
  const radius = span(belt, 'x') / 2;
  const depth = -34 - Math.min(...belt.map(v => v.y));
  const back = section(jacket, 99, 106.6).filter(v => v.y < -37);
  assert.ok(back.length > 250);
  for (const v of back) {
    const r = Math.hypot(v.x/radius, (v.y+34)/depth);
    assert.ok(r < .98, 'back corner outside the wrap at ' + v.z);
  }
});
