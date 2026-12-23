import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Box3, Matrix4, Ray, Vector3 } from 'three';
import { unpackGlb } from '../tools/animation_cast_models.mjs';
import { readPairedPose } from '../tools/readPairedPose.mjs';
import animationCastModels from '../tools/vite_animation_cast.mjs';

const plugin = animationCastModels();
const version = JSON.parse(plugin.config().define.__JQ_ANIMATION_CAST_VERSION__);
let serve;
plugin.configureServer({ middlewares: { use(fn) { serve = fn; } } });
const opening = unpackGlb(readFileSync(new URL('../public/assets/orbit/straight-arm-lock-opening.glb', import.meta.url)));

function mesh({ doc, bytes, offset }, name) {
  const node = doc.nodes.find(n => n.name === name);
  const { attributes, indices } = doc.meshes[node.mesh].primitives[0], skin = doc.skins[node.skin];
  function array(id) {
    const a = doc.accessors[id], view = doc.bufferViews[a.bufferView];
    const Type = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
    assert.equal(view.byteStride, undefined);
    const start = bytes.byteOffset + offset + (view.byteOffset || 0) + (a.byteOffset || 0);
    return new Type(bytes.buffer, start, a.count * { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type]);
  }
  const binds = array(skin.inverseBindMatrices);
  return { positions: array(attributes.POSITION), faces: array(indices),
    joints: array(attributes.JOINTS_0), weights: array(attributes.WEIGHTS_0),
    bones: skin.joints.map((id, i) => ({ id, bind: new Matrix4().fromArray(binds, 16 * i) })) };
}

// Identify the same triangles in both rigs using the opening's common Y-up bind space.
// Only the vertex selection uses that reference. Skin the actual published clip.
function patch(mesh, ref, include) {
  const { positions, faces, joints, weights } = mesh;
  assert.equal(positions.length, ref.length);
  const points = Array.from({ length: ref.length / 3 }, (_, i) =>
    include(ref[3 * i], ref[3 * i + 1], ref[3 * i + 2]) ? new Vector3() : null);
  const vertices = [], triangles = [], box = new Box3(), tmp = new Vector3();
  for (let i = 0; i < points.length; i++) if (points[i]) {
    vertices.push({ point: points[i], rest: new Vector3().fromArray(positions, 3 * i), start: 4 * i });
  }
  for (let i = 0; i < faces.length; i += 3) {
    const tri = [points[faces[i]], points[faces[i + 1]], points[faces[i + 2]]];
    if (tri.every(Boolean)) triangles.push({ tri, box: new Box3() });
  }
  assert.ok(triangles.length);
  return matrices => {
    box.makeEmpty();
    for (const { point, rest, start } of vertices) {
      point.set(0, 0, 0);
      for (let i = start; i < start + 4; i++) if (weights[i]) {
        point.addScaledVector(tmp.copy(rest).applyMatrix4(matrices[joints[i]]), weights[i]);
      }
      box.expandByPoint(point);
    }
    return { triangles, box };
  };
}

const ray = new Ray(), hit = new Vector3();
function crosses(edges, [a, b, c]) {
  for (let i = 0; i < 3; i++) {
    const p = edges[i], q = edges[(i + 1) % 3];
    ray.origin.copy(p);
    ray.direction.subVectors(q, p).normalize();
    if (ray.intersectTriangle(a, b, c, false, hit) && p.distanceToSquared(hit) < p.distanceToSquared(q)) return true;
  }
  return false;
}

function intersects(a, b) {
  if (!a.box.intersectsBox(b.box)) return false;
  const candidates = b.triangles.filter(t => t.box.setFromPoints(t.tri).intersectsBox(a.box));
  for (const t of a.triangles) {
    if (!t.box.setFromPoints(t.tri).intersectsBox(b.box)) continue;
    for (const u of candidates) {
      if (t.box.intersectsBox(u.box) && (crosses(t.tri, u.tri) || crosses(u.tri, t.tri))) return true;
    }
  }
  return false;
}

// A heel can also fold into its own ankle between the two patches above.
// Sweep along X, excluding triangles that share a vertex across a UV seam.
function folded({ triangles }) {
  for (const t of triangles) t.box.setFromPoints(t.tri);
  triangles.sort((a,b) => a.box.min.x - b.box.min.x);
  for (let i = 0; i < triangles.length; i++) {
    const a = triangles[i];
    for (let j = i + 1; j < triangles.length; j++) {
      const b = triangles[j];
      if (b.box.min.x > a.box.max.x) break;
      if (!a.box.intersectsBox(b.box)) continue;
      if (a.tri.some(p => b.tri.some(q => p.distanceToSquared(q) < 1e-10))) continue;
      if (crosses(a.tri, b.tri) || crosses(b.tri, a.tri)) return true;
    }
  }
  return false;
}


for (const move of ['double_leg', 'trap_roll_escape']) {
  test(`Classic ${move} keeps hands and feet clear of their own limbs and cuffs`, () => {
    let bytes;
    serve({ url: `/animations/${version}/Bjj/${move}.glb` },
      { setHeader() {}, end(value) { bytes = value; } }, err => { throw err || Error(move); });
    const model = unpackGlb(bytes), clip = readPairedPose(bytes);
    const frames = clip.subframeTimes.map(clip.sample);
    assert.ok(frames.length > 1);
    const reference = mesh(opening, 'UpperBody');
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
      const body = mesh(model, role + 'Body');
      const poses = frames.map(world => body.bones.map(({ id, bind }) => world[id].clone().multiply(bind)));
      for (const [arm, name] of [[true, 'GiJacket'], [false, 'GiPantsMesh']]) {
        const garment = mesh(model, role + name), fabric = mesh(opening, 'Upper' + name).positions;
        assert.deepEqual(garment.bones, body.bones);
        for (const side of [-1, 1]) {
          // Leave a strip between the patches to exclude the continuous joint surface.
          const joint = arm ? (side > 0 ? 8 : 32) : (side > 0 ? 57 : 62);
          const pivot = new Vector3().setFromMatrixPosition(reference.bones[joint].bind.clone().invert());
          const tip = patch(body, reference.positions, (x, y) => arm
            ? side * (x - pivot.x) > .01 : side * x > 0 && y < pivot.y + .018);
          const limb = patch(body, reference.positions, (x, y) => arm
            ? side * x > .45 && side * (x - pivot.x) < -.01
            : side * x > 0 && y > pivot.y + .032 && y < pivot.y + .30);
          const cuff = patch(garment, fabric, (x, y) => arm ? side * x > .45 : side * x > 0 && y < pivot.y + .32);
          const ankle = !arm && role === 'JQ_Attacker_' && patch(body, reference.positions,
            (x, y, z) => side * x > 0 && y < pivot.y + .15 && z < pivot.z + .095);
          for (const [i, pose] of poses.entries()) {
            const end = tip(pose);
            const label = `${role}${name} joint ${joint} at ${clip.subframeTimes[i]}s`;
            if (ankle && folded(ankle(pose))) assert.fail(label + ' folds over itself');
            if (intersects(end, limb(pose))) assert.fail(label + ' crosses skin');
            if (intersects(end, cuff(pose))) assert.fail(label + ' crosses fabric');
          }
        }
      }
    }
  });
}
