import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Box3, Ray, Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

function load(id) {
  const url = new URL('../public/assets/study-cast/' + assets[id], import.meta.url);
  return gunzipSync(readFileSync(url));
}

// The lining, fabric and cuff trim are separate connected panels. Follow every
// panel that reaches the forearm all the way back to its shoulder seam.
function jacket() {
  const data = load('jacket');
  const vertices = Array.from({ length: data.readUInt32LE(0) }, (_, i) => {
    const p = 8 + 52 * i;
    const joints = [];
    for (let j = 0; j < 4; j++) {
      const weight = data.readFloatLE(p + 36 + 4 * j);
      if (weight) joints.push({ weight, offset: 12 * data.readUInt16LE(p + 28 + 2 * j) });
    }
    const normal = new Vector3(data.readFloatLE(p + 12), data.readFloatLE(p + 16), data.readFloatLE(p + 20));
    return { x: data.readFloatLE(p), y: data.readFloatLE(p + 4), z: data.readFloatLE(p + 8), joints, normal };
  });
  const parent = vertices.map((_, i) => i);
  function root(i) {
    while (parent[i] !== i) i = parent[i];
    return i;
  }
  const faces = [];
  for (let p = 8 + 52 * vertices.length; p < data.length; p += 12) {
    const a = data.readUInt32LE(p), b = data.readUInt32LE(p + 4), c = data.readUInt32LE(p + 8);
    parent[root(a)] = root(c);
    parent[root(b)] = root(c);
    faces.push([a, b, c]);
  }
  const sides = [1, -1].map(side => {
    const panels = new Set();
    vertices.forEach(({ x }, i) => {
      if (side * x > 50) panels.add(root(i));
    });
    return faces.filter(([i]) => panels.has(root(i))).map(face => face.map(i => vertices[i]));
  });
  return { vertices, sides };
}

test('each sleeve blends into the shoulder across the inner seam and outer fabric', () => {
  const { vertices, sides } = jacket();
  for (const faces of sides) {
    const sleeve = new Set(faces.flat());
    // The tubes overlap the torso. The steepest change used to be on
    // the inside, where an edge lost 59% of its spine weight in 1 cm.
    for (const face of faces) for (let i = 0; i < 3; i++) {
      const a = face[i], b = face[(i + 1) % 3];
      if (Math.max(Math.abs(a.x), Math.abs(b.x)) > 33) continue;
      const length = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      let lost = 0;
      for (const { offset, weight } of a.joints) {
        const other = b.joints.find(j => j.offset === offset);
        lost += Math.max(0, weight - (other?.weight ?? 0));
      }
      assert.ok(lost <= .18 * length + 1e-5, 'abrupt shoulder weight change');
    }
    const onBack = v => v.z > 132 && v.y < -39 && v.normal.y < -.45 && Math.abs(v.x) > 12;
    const back = vertices.filter(v => !sleeve.has(v) && onBack(v));
    const alignment = [];
    for (const a of sleeve) {
      if (!onBack(a)) continue;
      for (const b of back) {
        if ((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2 < 1.7 ** 2) {
          alignment.push(a.normal.dot(b.normal));
        }
      }
    }
    // Adjacent panels should catch the same light through the join.
    assert.ok(alignment.length > 50);
    alignment.sort((a, b) => a - b);
    assert.ok(alignment[Math.floor(alignment.length / 2)] > .94);
  }
});

// Partition triangles once in bind space. Refit the boxes to the skinned
// vertices each frame, so the narrow test only sees close patches of cloth.
function sleeve(faces) {
  assert.ok(faces.length > 7000 && faces.some(([v]) => Math.abs(v.x) < 15), 'incomplete sleeve');
  const points = new Map();

  function build(triangles) {
    const box = new Box3();
    const node = { box, version: -1 };
    if (triangles.length <= 128) node.vertices = [...new Set(triangles.flatMap(t => t.points))];
    if (triangles.length <= 8) return { ...node, triangles };
    for (const t of triangles) box.expandByPoint(t.center);
    const { x, y, z } = box.getSize(new Vector3());
    const axis = x >= y && x >= z ? 'x' : y > z ? 'y' : 'z';
    triangles.sort((a, b) => a.center[axis] - b.center[axis]);
    const half = triangles.length >> 1;
    node.left = build(triangles.slice(0, half));
    node.right = build(triangles.slice(half));
    return node;
  }
  const tree = build(faces.map(([a, b, c]) => ({
    center: new Vector3().add(a).add(b).add(c).divideScalar(3),
    points: [a, b, c].map(v => {
      if (!points.has(v)) points.set(v, new Vector3());
      return points.get(v);
    }),
    box: new Box3(),
  })));
  // Pre-weight the local coordinates and store influences contiguously.
  const transforms = [];
  for (const v of points.keys()) {
    transforms.push(v.joints.length);
    for (const { weight, offset } of v.joints) {
      transforms.push(weight * v.x, weight * v.y, weight * v.z, weight, offset);
    }
  }
  const bind = new Float64Array(transforms);
  const positions = Array.from(points.values());
  return pose => {
    let p = 0;
    for (const world of positions) {
      let u = 0, v = 0, w = 0;
      const count = bind[p++];
      for (let j = 0; j < count; j++) {
        const x = bind[p++], y = bind[p++], z = bind[p++], weight = bind[p++], i = bind[p++];
        u += pose[i] * x + pose[i + 1] * y + pose[i + 2] * z + pose[i + 3] * weight;
        v += pose[i + 4] * x + pose[i + 5] * y + pose[i + 6] * z + pose[i + 7] * weight;
        w += pose[i + 8] * x + pose[i + 9] * y + pose[i + 10] * z + pose[i + 11] * weight;
      }
      world.set(u, v, w);
    }
    return tree;
  };
}

// A non-coplanar crossing has a triangle edge meeting the opposite face.
// Test all three finite segments in both directions.
const ray = new Ray(), hit = new Vector3();
function crosses(edges, [a, b, c]) {
  for (let i = 0; i < 3; i++) {
    const p = edges[i], q = edges[(i + 1) % 3];
    ray.origin.copy(p);
    ray.direction.subVectors(q, p).normalize();
    if (ray.intersectTriangle(a, b, c, false, hit) && p.distanceToSquared(hit) <= p.distanceToSquared(q)) return true;
  }
  return false;
}

// Refit broad boxes once per frame. Only test finer boxes when their
// parent patches overlap. Several arm pairs can visit the same patch.
let version = 0;
function bounds(node) {
  if (node.version !== version) {
    if (node.vertices) node.box.setFromPoints(node.vertices);
    else node.box.copy(bounds(node.left)).union(bounds(node.right));
    node.version = version;
  }
  return node.box;
}

function intersect(a, b) {
  if (!bounds(a).intersectsBox(bounds(b))) return false;
  if (a.left) return intersect(b, a.left) || intersect(b, a.right);
  if (b.left) return intersect(a, b.left) || intersect(a, b.right);
  for (const y of b.triangles) y.box.setFromPoints(y.points);
  for (const x of a.triangles) {
    x.box.setFromPoints(x.points);
    if (!x.box.intersectsBox(b.box)) continue;
    for (const y of b.triangles) {
      if (!x.box.intersectsBox(y.box)) continue;
      if (crosses(x.points, y.points) || crosses(y.points, x.points)) return true;
    }
  }
  return false;
}

test('opposing gi sleeves stay separate through every paired technique', () => {
  const { sides } = jacket();
  const lead = sides.map(sleeve), partner = sides.map(sleeve);
  const takes = Object.keys(assets).filter(id => id.startsWith('take-'));
  assert.ok(takes.length >= 18);
  for (const id of takes) {
    const data = load(id);
    const count = data.readUInt32LE(8);
    assert.ok(count > 0 && data.length === 104 + count * (16 + 134 * 48), id);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + count * 16, count * 134 * 12);
    assert.ok(poses.every(Number.isFinite), id);
    for (let f = 0; f < count; f++) {
      version++;
      const start = f * 134 * 12;
      const a = lead.map(skin => skin(poses.subarray(start)));
      const b = partner.map(skin => skin(poses.subarray(start + 65 * 12)));
      for (const i of [0, 1]) for (const j of [0, 1]) {
        assert.ok(!intersect(a[i], b[j]), `${id} frame ${f} lead ${'LR'[i]} vs partner ${'LR'[j]}`);
      }
    }
  }
  assert.ok(version >= 2902);
});
