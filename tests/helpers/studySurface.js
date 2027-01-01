import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Box3, Ray, Triangle, Vector3 } from 'three';
import { sleeveBend, sleevePanels } from '../../src/unreal/sleeveBend.js';
import { prepareWrists } from '../../src/unreal/wristVolume.js';
import assets from '../../src/unreal/studyAssets.json' with { type: 'json' };

export function load(name) {
  return gunzipSync(readFileSync(new URL('../../public/assets/study-cast/' + assets[name], import.meta.url)));
}

// Use the same 52-byte records and indexed triangles as the study player.
export function geometry(name) {
  const bytes = load(name);
  const count = bytes.readUInt32LE(0);
  const v = new Float32Array(bytes.buffer, bytes.byteOffset + 8, 13 * count);
  const joints = new Uint16Array(v.buffer, v.byteOffset, count * 26);
  const indices = new Uint32Array(v.buffer, v.byteOffset + v.byteLength, bytes.readUInt32LE(4));
  assert.ok(count > 0 && indices.length > 0 && indices.length % 3 === 0 && indices.every(i => i < count));
  return { count, v, joints, indices };
}

export function bodyWrists(points, { count, v, joints } = geometry('body')) {
  const bones = new Uint16Array(count*4), weights = new Float32Array(count*4);
  const normals = new Float32Array(count*3);
  for (let i = 0; i < count; i++) {
    points.set(v.subarray(i*13, i*13+3), i*3);
    normals.set(v.subarray(i*13+3, i*13+6), i*3);
    bones.set(joints.subarray(i*26+14, i*26+18), i*4);
    weights.set(v.subarray(i*13+9, i*13+13), i*4);
  }
  return prepareWrists(points,normals,bones,weights);
}

// Partition each garment once in bind space, then refit the boxes to the
// actual posed vertices. A shared triangle can only cross a nearby patch.
export function mesh(name, { drape = false, select } = {}) {
  const { count, v, joints, indices } = geometry(name);
  const faces = [];
  for (let i = 0; i < indices.length; i += 3) {
    const center = [0, 1, 2].map(k =>
      v[indices[i]*13+k] + v[indices[i+1]*13+k] + v[indices[i+2]*13+k]);
    // Optional panel selection uses each triangle's bind-space centre in cm.
    if (!select || select(center[0]/3, center[1]/3, center[2]/3, i, indices, v, joints)) {
      faces.push({ i, center });
    }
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
    if (list.length <= 128) {
      node.group = Uint32Array.from(new Set(order.subarray(node.start, node.end)));
    }
    return node;
  }

  assert.ok(faces.length, 'empty mesh selection for ' + name);
  const root = build(faces);
  const active = select && Uint32Array.from(new Set(order.subarray(0, end)));
  const points = drape ? new Float32Array(count * 3) : new Float64Array(count * 3);
  // Use the same jacket panels and elbow offsets as prepareSleeves. Only
  // vertex positions are needed here, so skip the lighting normals.
  let sleeves;
  if (drape && name === 'jacket') {
    for (let i = 0; i < count; i++) points.set(v.subarray(i*13, i*13+3), i*3);
    sleeves = sleevePanels(points, indices);
  }
  const wrists = name === 'body' && bodyWrists(points, { count, v, joints });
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
  function skin(m, pressure, volume, reflectedRest) {
    const left = sleeves && sleeveBend(m, 0, 1, pressure?.[0], pressure?.crouch);
    const right = sleeves && sleeveBend(m, 0, -1, pressure?.[1], pressure?.crouch);
    for (let p = 0; p < (active ? active.length : count); p++) {
      const i = active ? active[p] : p;
      const j = 13*i;
      // The standing waist and rank tape adjust in reflected bind space.
      const x = reflectedRest ? reflectedRest[3*i] : v[j];
      const y = reflectedRest ? -reflectedRest[3*i+1] : v[j+1];
      const z = reflectedRest ? reflectedRest[3*i+2] : v[j+2];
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
      if (sleeves?.[i] && Math.abs(x) > 16) (x > 0 ? left : right).adjust(x, points, 3*i, y, z);
    }
    if (wrists) wrists.pose(m,0,volume);
    version++;
  }
  function triangle(start, out) {
    for (let k = 0; k < 3; k++) out[k].fromArray(points, 3*order[start+k]);
  }
  return { name, root, skin, triangle, refit, points };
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

export function crosses(source, target, a = source.root, b = target.root) {
  if (!source.refit(a).intersectsBox(target.refit(b))) return false;
  if (a.left && a.end-a.start >= b.end-b.start) {
    return crosses(source, target, a.left, b) || crosses(source, target, a.right, b);
  }
  if (b.left) return crosses(source, target, a, b.left) || crosses(source, target, a, b.right);
  for (let i = a.start; i < a.end; i += 3) {
    source.triangle(i, first);
    ba.setFromPoints(first);
    if (!ba.intersectsBox(b.bounds)) continue;
    for (let j = b.start; j < b.end; j += 3) {
      target.triangle(j, second);
      if (ba.intersectsBox(bb.setFromPoints(second)) && (pierces(first, second) || pierces(second, first))) return true;
    }
  }
  return false;
}

// Check the distance between posed surfaces in cm. The joint centres
// alone cannot distinguish a fingertip hold from a hovering hand.
export function touches(hand, target, gap) {
  const points = [new Vector3(), new Vector3(), new Vector3()];
  const face = new Triangle(), closest = new Vector3();
  function near(p, node) {
    if (target.refit(node).distanceToPoint(p) > gap) return false;
    if (node.left) return near(p, node.left) || near(p, node.right);
    for (let j = node.start; j < node.end; j += 3) {
      target.triangle(j, [face.a, face.b, face.c]);
      if (face.closestPointToPoint(p, closest).distanceTo(p) <= gap) return true;
    }
    return false;
  }
  for (let j = 0; j < hand.root.end; j += 3) {
    hand.triangle(j, points);
    if (points.some(p => near(p, target.root))) return true;
  }
  return false;
}
