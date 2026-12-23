import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Box3, Ray, Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

function load(name) {
  return gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets[name], import.meta.url)));
}

const names = Object.keys(assets);
const styles = names.filter(name => name.startsWith('hair-'));
const takes = names.filter(name => name.startsWith('take-'));

// Use the same 52-byte records and indexed triangles as the study player.
function geometry(name) {
  const bytes = load(name);
  const count = bytes.readUInt32LE(0);
  const v = new Float32Array(bytes.buffer, bytes.byteOffset + 8, 13 * count);
  const joints = new Uint16Array(v.buffer, v.byteOffset, count * 26);
  const indices = new Uint32Array(v.buffer, v.byteOffset + v.byteLength, bytes.readUInt32LE(4));
  assert.ok(indices.every(i => i < count));
  return { count, v, joints, indices };
}

test('hair roots stay on the skull while loose hair can move independently', () => {
  assert.ok(styles.length >= 17);
  let movable = 0;
  for (const name of styles) {
    const { count, v, joints, indices } = geometry(name);
    assert.ok(indices.length > 18000);
    // The first 785 vertices form the common scalp cap. The four
    // closest cuts contain only a cap with higher tessellation.
    let flexible = false;
    const cap = count === 3841 ? count : 785;
    for (let i = 0; i < count; i++) {
      let total = 0, scalp = 0;
      for (let k = 0; k < 4; k++) {
        const weight = v[i * 13 + 9 + k], joint = joints[i * 26 + 14 + k];
        assert.ok(weight >= 0 && (weight === 0 || joint === 54 || joint === 0), name);
        total += weight;
        if (joint === 54) scalp += weight;
      }
      assert.ok(Math.abs(total - 1) < 1e-6 && scalp > 0, name);
      if (i < cap) assert.equal(scalp, 1, name + ' displaced a root');
      else if (scalp < 1) flexible = true;
    }
    if (flexible) movable++;
  }
  assert.ok(movable >= 13);
});

// Partition each garment once in bind space, then refit the boxes to the
// actual posed vertices. A shared triangle can only cross a nearby patch.
function mesh(name) {
  const { count, v, joints, indices } = geometry(name);
  const faces = [];
  for (let i = 0; i < indices.length; i += 3) {
    const center = [0, 1, 2].map(k =>
      v[indices[i]*13+k] + v[indices[i+1]*13+k] + v[indices[i+2]*13+k]);
    faces.push({ i, center });
  }
  const order = new Uint32Array(indices.length);
  let end = 0;
  function build(list) {
    const node = { start: end, end: end + list.length * 3, version: -1, bounds: new Box3() };
    if (list.length <= 8) {
      for (const { i } of list) for (let j = 0; j < 3; j++) order[end++] = indices[i+j];
      return node;
    }
    const span = [0, 1, 2].map(d => {
      let lo = Infinity, hi = -Infinity;
      for (const f of list) {
        lo = Math.min(lo, f.center[d]);
        hi = Math.max(hi, f.center[d]);
      }
      return hi - lo;
    });
    const d = span.indexOf(Math.max(...span));
    list.sort((a, b) => a.center[d] - b.center[d]);
    const mid = list.length >> 1;
    node.left = build(list.slice(0, mid));
    node.right = build(list.slice(mid));
    if (list.length <= 128 && list.length > 64) {
      node.group = Uint32Array.from(new Set(order.subarray(node.start, node.end)));
    }
    return node;
  }

  const root = build(faces);
  const points = new Float64Array(count * 3);
  let version = 0;

  // Cache the boxes of small groups. Descend to individual triangles
  // only when the posed groups on both athletes overlap.
  function refit(node) {
    const box = node.bounds;
    if (node.version === version) return box;
    node.version = version;
    if (node.left && !node.group) return box.copy(refit(node.left)).union(refit(node.right));
    const ids = node.group ?? order;
    const start = node.group ? 0 : node.start;
    const limit = node.group ? ids.length : node.end;
    let x = Infinity, y = Infinity, z = Infinity;
    let u = -Infinity, v = -Infinity, w = -Infinity;
    for (let j = start; j < limit; j++) {
      const k = 3 * ids[j];
      x = Math.min(x, points[k]); y = Math.min(y, points[k+1]); z = Math.min(z, points[k+2]);
      u = Math.max(u, points[k]); v = Math.max(v, points[k+1]); w = Math.max(w, points[k+2]);
    }
    box.min.set(x, y, z);
    box.max.set(u, v, w);
    return box;
  }
  function skin(m) {
    for (let i = 0; i < count; i++) {
      const j = 13*i, x = v[j], y = v[j+1], z = v[j+2];
      let px = 0, py = 0, pz = 0;
      for (let k = 0; k < 4; k++) {
        const w = v[j+9+k];
        if (!w) continue;
        const b = 12*joints[i*26+14+k];
        px += w*(x*m[b]+y*m[b+1]+z*m[b+2]+m[b+3]);
        py += w*(x*m[b+4]+y*m[b+5]+z*m[b+6]+m[b+7]);
        pz += w*(x*m[b+8]+y*m[b+9]+z*m[b+10]+m[b+11]);
      }
      points[3*i] = px; points[3*i+1] = py; points[3*i+2] = pz;
    }
    version++;
  }
  function triangle(start, out) {
    for (let k = 0; k < 3; k++) out[k].fromArray(points, 3*order[start+k]);
  }
  return { name, root, skin, triangle, refit };
}

const ray = new Ray(), hit = new Vector3();
const ba = new Box3(), bb = new Box3();
const first = [new Vector3(), new Vector3(), new Vector3()];
const second = [new Vector3(), new Vector3(), new Vector3()];

function pierces(points, [a, b, c]) {
  for (let k = 0; k < 3; k++) {
    const p = points[k], q = points[(k+1)%3];
    ray.origin.copy(p);
    ray.direction.subVectors(q, p).normalize();
    if (ray.intersectTriangle(a, b, c, false, hit)
      && !hit.equals(p) && hit.distanceToSquared(p) < q.distanceToSquared(p)) return true;
  }
  return false;
}

function crosses(hair, target, a = hair.root, b = target.root) {
  if (!hair.refit(a).intersectsBox(target.refit(b))) return false;
  if (a.left && a.end-a.start >= b.end-b.start) {
    return crosses(hair, target, a.left, b) || crosses(hair, target, a.right, b);
  }
  if (b.left) return crosses(hair, target, a, b.left) || crosses(hair, target, a, b.right);
  for (let i = a.start; i < a.end; i += 3) {
    hair.triangle(i, first);
    ba.setFromPoints(first);
    for (let j = b.start; j < b.end; j += 3) {
      target.triangle(j, second);
      if (ba.intersectsBox(bb.setFromPoints(second)) && (pierces(first, second) || pierces(second, first))) return true;
    }
  }
  return false;
}

test('posed hair clears both gis, hands and feet through every technique', () => {
  assert.ok(takes.length >= 20);
  assert.ok(takes.includes('take-guillotine-defense') && takes.includes('take-straight-armlock-mount'));
  const fringe = mesh('hair-fringe');
  const hair = styles.filter(name => name !== fringe.name).map(mesh);
  const parts = [0, 1].map(() => ['jacket', 'pants', 'belt', 'body', 'face-original'].map(mesh));
  const pair = [new Float32Array(67*12), new Float32Array(67*12)];
  let sample = 0, sweeps = 0;
  for (const id of takes) {
    const bytes = load(id), frames = bytes.readUInt32LE(8);
    assert.equal(bytes.length, 104 + frames * (16 + 134*48));
    const all = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames*16, frames*134*12);
    assert.ok(frames > 0 && all.every(Number.isFinite));
    for (let f = 0; f < frames; f++) {
      // The loose-hair transform may compress and slide around the head.
      // Its pivot must follow the skull even on frames between mesh probes.
      for (const actor of [0, 1]) {
        const start = (f * 134 + 65 * actor) * 12;
        const pivot = k => -33.2 * all[k + 1] + 164.2 * all[k + 2] + all[k + 3];
        const delta = k => pivot(start + k) - pivot(start + k + 54 * 12);
        assert.ok(Math.hypot(delta(0), delta(4), delta(8)) < 8,
          id + ' frame ' + f + ' actor ' + actor + ' displaced the hair pivot');
      }

      // Sample every frame through both choke contacts and the step over
      // the head. The rolled sleeve can catch even short hair at the temple.
      const close = (id === 'take-guillotine-defense' && f >= 154 && f <= 179)
        || (id === 'take-rear-naked-choke' && f >= 86 && f <= 113)
        || (id === 'take-straight-armlock-mount' && f >= 200 && f <= 244);
      const elbowEscape = id === 'take-elbow-escape-fish-hook' && f === 155;
      if (f % 8 && f !== frames-1 && !close && !elbowEscape) continue;
      const sweep = (id === 'take-guillotine-defense' && f === 164)
        || (id === 'take-rear-naked-choke' && f === 103)
        || (id === 'take-straight-armlock-mount' && (f === 212 || f === 231));
      if (sweep) sweeps++;
      const cuts = sweep ? hair : [hair[sample++ % hair.length]];
      for (const actor of [0, 1]) {
        const start = (f*134+65*actor)*12, eyes = (f*134+130+2*actor)*12;
        pair[actor].set(all.subarray(start, start+65*12));
        pair[actor].set(all.subarray(eyes, eyes+24), 65*12);
        for (const part of parts[actor]) part.skin(pair[actor]);
      }
      // These two cuts brush past each other as the heads turn.
      if (elbowEscape) {
        const bob = hair.find(h => h.name === 'hair-messy-bob');
        const braids = hair.find(h => h.name === 'hair-twisted-braids');
        bob.skin(pair[0]);
        braids.skin(pair[1]);
        assert.ok(!crosses(bob, braids), 'Elbow Escape frame 155 hair crossing');
      }
      for (const actor of [0, 1]) {
        fringe.skin(pair[actor]);
        for (const cut of cuts) cut.skin(pair[actor]);
        for (const other of [0, 1]) {
          for (const part of parts[other]) {
            if (actor === other && part.name === 'face-original') continue;
            for (const style of [fringe, ...cuts]) {
              if (crosses(style, part)) {
                assert.fail(id + ' frame ' + f + ' actor ' + actor + ' ' + style.name + ' crossed actor ' + other + ' ' + part.name);
              }
            }
          }
        }
        for (const cut of cuts) {
          cut.skin(pair[1 - actor]);
          if (crosses(fringe, cut)) {
            assert.fail(id + ' frame ' + f + ' actor ' + actor + ' fringe crossed opposing ' + cut.name);
          }
        }
      }
    }
  }
  assert.ok(sample >= hair.length);
  assert.equal(sweeps, 4);
});
