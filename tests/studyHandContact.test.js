import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Box3, Ray, Triangle, Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

function load(name) {
  return gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets[name], import.meta.url)));
}

function triangles(name) {
  const bytes = load(name);
  const vertices = Array.from({ length: bytes.readUInt32LE(0) }, (_, i) => {
    const p = 8 + i * 52;
    const bind = [bytes.readFloatLE(p), bytes.readFloatLE(p + 4), bytes.readFloatLE(p + 8)];
    const weights = [];
    for (let j = 0; j < 4; j++) {
      const bone = bytes.readUInt16LE(p + 28 + j * 2), w = bytes.readFloatLE(p + 36 + j * 4);
      if (w) {
        assert.ok(bone < 67 && w > 0);
        weights.push({ bone, w });
      }
    }
    return { bind, weights };
  });
  const faces = [];
  for (let p = 8 + vertices.length * 52; p < bytes.length; p += 12) {
    const points = [0, 4, 8].map(k => vertices[bytes.readUInt32LE(p + k)]);
    faces.push({ points, center: [0, 1, 2].map(d => points[0].bind[d] + points[1].bind[d] + points[2].bind[d]) });
  }
  return faces;
}

// Keep neighbouring triangles together in bind space. Preweight the bind
// coordinates so the per-frame work is a series of short dot products.
function mesh(faces, source = false) {
  const vertices = new Map(), coeff = [], indices = [], offsets = [];
  function split(group) {
    const start = indices.length;
    const node = {
      start, end: start + group.length * 3, left: null, right: null,
      frame: -1, outer: null, box: new Float64Array(6),
    };
    // The posed patch lies within the union's bounding box because every
    // skin weight is nonnegative. Include the actual sums, even when single
    // precision rounding makes them differ slightly from one. Refit the two
    // hands directly for tighter bounds on the moving fingers.
    if (!source && group.length > 192) {
      const byJoint = new Map();
      for (const face of group) for (const { bind, weights } of face.points) {
        let sum = 0;
        for (const { w } of weights) sum += w;
        for (const { bone } of weights) {
          if (!byJoint.has(bone)) {
            byJoint.set(bone, [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, Infinity, -Infinity]);
          }
          const b = byJoint.get(bone);
          for (let d = 0; d < 3; d++) {
            b[d] = Math.min(b[d], bind[d]);
            b[d + 3] = Math.max(b[d + 3], bind[d]);
          }
          b[6] = Math.min(b[6], sum);
          b[7] = Math.max(b[7], sum);
        }
      }
      node.outer = new Float64Array([...byJoint].flatMap(([bone, [x, y, z, u, v, w, a, b]]) =>
        [bone * 12, (x + u) / 2, (y + v) / 2, (z + w) / 2, (u - x) / 2, (v - y) / 2, (w - z) / 2, a, b]));
    }
    if (group.length <= 6) {
      for (const face of group) for (const v of face.points) {
        if (!vertices.has(v)) {
          vertices.set(v, vertices.size);
          offsets.push(coeff.length);
          for (const { bone, w } of v.weights) coeff.push(bone * 12, w * v.bind[0], w * v.bind[1], w * v.bind[2], w);
        }
        indices.push(vertices.get(v));
      }
      return node;
    }
    const span = [0, 1, 2].map(d => {
      let min = Infinity, max = -Infinity;
      for (const { center } of group) {
        min = Math.min(min, center[d]);
        max = Math.max(max, center[d]);
      }
      return max - min;
    });
    const d = span.indexOf(Math.max(...span));
    group.sort((a, b) => a.center[d] - b.center[d]);
    node.left = split(group.slice(0, group.length >> 1));
    node.right = split(group.slice(group.length >> 1));
    return node;
  }
  const root = split(faces);
  offsets.push(coeff.length);
  const bind = new Float64Array(coeff), range = new Uint32Array(offsets), idx = new Uint32Array(indices);
  const xyz = new Float64Array(vertices.size * 3), last = new Int32Array(vertices.size);
  let pose;

  function update(node, frame) {
    if (node.frame === frame) return node.box;
    node.frame = frame;
    const box = node.box;
    if (node.outer) {
      // Transform each joint's bind-space center and half-extents.
      const m = node.outer;
      for (let d = 0; d < 3; d++) {
        let min = Infinity, max = -Infinity;
        for (let j = 0; j < m.length; j += 9) {
          const p = m[j] + 4 * d, a = pose[p], b = pose[p + 1], c = pose[p + 2];
          const u = a * m[j + 1] + b * m[j + 2] + c * m[j + 3] + pose[p + 3];
          const r = Math.abs(a) * m[j + 4] + Math.abs(b) * m[j + 5] + Math.abs(c) * m[j + 6];
          min = Math.min(min, (u - r) * (u < r ? m[j + 8] : m[j + 7]));
          max = Math.max(max, (u + r) * (u > -r ? m[j + 8] : m[j + 7]));
        }
        box[d] = min;
        box[d + 3] = max;
      }
    } else if (node.end - node.start <= 3 * 128) {
      let loX = Infinity, loY = Infinity, loZ = Infinity;
      let hiX = -Infinity, hiY = -Infinity, hiZ = -Infinity;
      for (let i = node.start; i < node.end; i++) {
        if (last[idx[i]] !== frame) {
          skinPoint(idx[i]);
          last[idx[i]] = frame;
        }
        const p = 3 * idx[i], x = xyz[p], y = xyz[p + 1], z = xyz[p + 2];
        loX = Math.min(x, loX); loY = Math.min(y, loY); loZ = Math.min(z, loZ);
        hiX = Math.max(x, hiX); hiY = Math.max(y, hiY); hiZ = Math.max(z, hiZ);
      }
      box[0] = loX; box[1] = loY; box[2] = loZ;
      box[3] = hiX; box[4] = hiY; box[5] = hiZ;
    } else {
      const a = update(node.left, frame), b = update(node.right, frame);
      for (let i = 0; i < 3; i++) {
        box[i] = Math.min(a[i], b[i]);
        box[i + 3] = Math.max(a[i + 3], b[i + 3]);
      }
    }
    return box;
  }

  function skin(next) { pose = next; }
  function skinPoint(i) {
    let u = 0, v = 0, w = 0;
    for (let k = range[i]; k < range[i + 1]; k += 5) {
      const p = bind[k], x = bind[k + 1], y = bind[k + 2], z = bind[k + 3], t = bind[k + 4];
      u += x * pose[p] + y * pose[p + 1] + z * pose[p + 2] + t * pose[p + 3];
      v += x * pose[p + 4] + y * pose[p + 5] + z * pose[p + 6] + t * pose[p + 7];
      w += x * pose[p + 8] + y * pose[p + 9] + z * pose[p + 10] + t * pose[p + 11];
    }
    xyz[3 * i] = u; xyz[3 * i + 1] = v; xyz[3 * i + 2] = w;
  }
  function triangle(i, vectors) {
    for (let k = 0; k < 3; k++) vectors[k].fromArray(xyz, idx[i + k] * 3);
  }
  return { root, update, skin, triangle };
}

const ray = new Ray(), hit = new Vector3();
const ba = new Box3(), bb = new Box3(), face = new Triangle();
const first = [new Vector3(), new Vector3(), new Vector3()];
const second = [new Vector3(), new Vector3(), new Vector3()];

// A transverse crossing has at least one finite edge cutting the opposite
// triangle. Test both directions and exclude a touch at the endpoints.
function pierces(points, [a, b, c]) {
  for (let i = 0; i < 3; i++) {
    const p = points[i], q = points[(i + 1) % 3];
    ray.origin.copy(p);
    ray.direction.subVectors(q, p).normalize();
    if (ray.intersectTriangle(a, b, c, false, hit)
      && !hit.equals(p) && hit.distanceToSquared(p) < q.distanceToSquared(p)) return true;
  }
  return false;
}

function meets(hand, target, frame, gap = 0, a = hand.root, b = target.root) {
  const x = hand.update(a, frame), y = target.update(b, frame);
  for (let d = 0; d < 3; d++) {
    if (x[d] > y[d + 3] + gap || y[d] > x[d + 3] + gap) return false;
  }
  if (a.left && a.end - a.start >= b.end - b.start) {
    return meets(hand, target, frame, gap, a.left, b) || meets(hand, target, frame, gap, a.right, b);
  }
  if (b.left) return meets(hand, target, frame, gap, a, b.left) || meets(hand, target, frame, gap, a, b.right);
  for (let i = a.start; i < a.end; i += 3) {
    hand.triangle(i, first);
    ba.setFromPoints(first).expandByScalar(gap);
    for (let j = b.start; j < b.end; j += 3) {
      target.triangle(j, second);
      if (!ba.intersectsBox(bb.setFromPoints(second))) continue;
      if (gap) {
        face.set(second[0], second[1], second[2]);
        for (const p of first) if (face.closestPointToPoint(p, hit).distanceToSquared(p) <= gap * gap) return true;
      } else if (pierces(first, second) || pierces(second, first)) return true;
    }
  }
  return false;
}

test('hands and fingers stay outside the other athlete and gi throughout every technique', () => {
  const body = triangles('body');
  // The body part contains the exposed extremities and neck. The two
  // disconnected hand meshes include the wrists under the sleeve linings.
  const hands = [1, -1].map(side => {
    const faces = body.filter(f => f.points.some(v => v.bind[0] * side > 50));
    assert.ok(faces.length >= 3700);
    const bones = new Set(faces.flatMap(f => f.points.flatMap(v => v.weights.map(w => w.bone))));
    for (const first of [9, 13, 17, 21, 25]) {
      assert.ok(bones.has(first + 2 + (side < 0 ? 24 : 0)), 'missing fingertip');
    }
    return mesh(faces, true);
  });
  const variants = Object.keys(assets).filter(id => /^(stripe-|patch-|face-)/.test(id));
  const ids = ['body', 'jacket', 'pants', 'belt', ...variants];
  const targets = ids.map(name => ({ name, m: mesh(triangles(name)) }));
  const poses = [new Float32Array(67 * 12), new Float32Array(67 * 12)];
  let version = 0;
  const takes = Object.keys(assets).filter(id => id.startsWith('take-'));
  assert.ok(takes.length >= 20);
  for (const id of takes) {
    const bytes = load(id), frames = bytes.readUInt32LE(8);
    assert.equal(bytes.length, 104 + frames * (16 + 134 * 48));
    const all = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames * 16, frames * 134 * 12);
    assert.ok(frames > 0 && all.every(Number.isFinite));
    for (let f = 0; f < frames; f++) {
      for (const actor of [0, 1]) {
        const start = 12 * (134 * f + 65 * actor), eyes = 12 * (134 * f + 130 + 2 * actor);
        poses[actor].set(all.subarray(start, start + 65 * 12));
        poses[actor].set(all.subarray(eyes, eyes + 24), 65 * 12);
      }
      for (const actor of [0, 1]) {
        version++;
        for (const hand of hands) hand.skin(poses[actor]);
        for (const { name, m } of targets) {
          m.skin(poses[1 - actor]);
          for (const side of [0, 1]) {
            if (meets(hands[side], m, version)) {
              assert.fail(`${id} frame ${f} actor ${actor} ${'LR'[side]} hand crossed opponent ${name}`);
            }
          }
        }
      }
    }
  }
  assert.ok(version >= 2 * 3437);
});

test('the wrist follows the forearm without folding the hand back into its sleeve', () => {
  function direction(pose, joint, x, y, z) {
    const row = offset => pose[offset] * x + pose[offset + 1] * y + pose[offset + 2] * z;
    const start = joint * 12;
    return new Vector3(row(start), row(start + 4), row(start + 8));
  }
  for (const id of Object.keys(assets).filter(key => key.startsWith('take-'))) {
    const bytes = load(id), frames = bytes.readUInt32LE(8);
    const poses = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames * 16, frames * 134 * 12);
    for (let f = 0; f < frames; f++) {
      for (const actor of [0, 1]) for (const side of [1, -1]) {
        const pose = poses.subarray((f * 134 + 65 * actor) * 12);
        const wrist = side === 1 ? 8 : 32;
        // Elbow to wrist and wrist to middle knuckle in the bind pose.
        const arm = direction(pose, wrist - 1, side * 24.35, .76, 0);
        const palm = direction(pose, wrist, side * 11.54, 1.51, -.47);
        const angle = arm.angleTo(palm) * 180 / Math.PI;
        const volume = direction(pose, wrist - 1, 1, 0, 0).dot(
          direction(pose, wrist - 1, 0, 1, 0).cross(direction(pose, wrist - 1, 0, 0, 1)));
        assert.ok(volume > .35 && angle < 96, `${id} frame ${f} actor ${actor} wrist ${wrist} at ${angle} degrees`);
      }
    }
  }
});

test('exposed hands clear the wearer’s hem and opposite sleeve throughout every technique', () => {
  const skin = triangles('body');
  const hands = [1, -1].map(side =>
    mesh(skin.filter(t => t.points.some(v => v.bind[0] * side > 65.8)), true));
  // Keep the cuff lining out of this check. It wraps the skin intentionally.
  const jacket = triangles('jacket');
  const opposite = [1, -1].map(side =>
    mesh(jacket.filter(t => t.points.every(v => v.bind[0] * side < -30))));
  const hem = mesh(jacket.filter(t =>
    t.points.every(v => Math.abs(v.bind[0]) < 21 && v.bind[2] < 116)));
  let version = 0;
  for (const id of Object.keys(assets).filter(key => key.startsWith('take-'))) {
    const bytes = load(id), frames = bytes.readUInt32LE(8);
    const poses = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames * 16, frames * 134 * 12);
    for (let f = 0; f < frames; f++) for (const actor of [0, 1]) {
      const pose = poses.subarray((f * 134 + 65 * actor) * 12);
      hem.skin(pose);
      version++;
      for (const [side, hand] of hands.entries()) {
        hand.skin(pose);
        opposite[side].skin(pose);
        assert.ok(!meets(hand, opposite[side], version),
          `${id} frame ${f} actor ${actor} hand ${side} crossed the opposite sleeve`);
        assert.ok(!meets(hand, hem, version), `${id} frame ${f} actor ${actor} hand ${side} crossed the hem`);
      }
    }
  }
});

test('Hip Toss maintains the sleeve grip through the turn and finish', () => {
  // The left palm or fingers must stay within 8 mm of the opposing right
  // sleeve. Exclude the hidden wrist extension and the jacket trunk.
  const hand = mesh(triangles('body').filter(t => t.points.every(v => v.bind[0] >= 70.3)), true);
  const sleeve = mesh(triangles('jacket').filter(t => t.points.every(v => v.bind[0] < -30)));
  const bytes = load('take-hip-toss'), frames = bytes.readUInt32LE(8);
  const poses = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames * 16, frames * 134 * 12);
  for (let f = 0; f < frames; f++) {
    const start = f * 134 * 12;
    hand.skin(poses.subarray(start));
    sleeve.skin(poses.subarray(start + 65 * 12));
    assert.ok(meets(hand, sleeve, f + 1, .8), 'lost the sleeve grip at frame ' + f);
  }
});
