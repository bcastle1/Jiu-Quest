import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Box3, Matrix4, Ray, Vector3 } from 'three';
import { UNITY_PREVIEWS } from '../src/unity/bridge.js';
import { unpackGlb } from '../tools/animation_cast_models.mjs';
import { fitLegacyShoulders } from '../tools/legacy_shoulders.mjs';
import { readPairedPose } from '../tools/readPairedPose.mjs';
import animationCastModels, { fitLegacyGarments } from '../tools/vite_animation_cast.mjs';

const plugin = animationCastModels();
const version = JSON.parse(plugin.config().define.__JQ_ANIMATION_CAST_VERSION__);
let serve;
plugin.configureServer({ middlewares: { use(fn) { serve = fn; } } });
const opening = unpackGlb(readFileSync(new URL('../public/assets/orbit/straight-arm-lock-opening.glb', import.meta.url)));
// DojoStage.cs places the 40 mm tiles 7 mm above the scene origin.
const tatami = .007 + .04 / 2;

function published(move) {
  let bytes;
  serve({ url: `/animations/${version}/Bjj/${move}.glb` },
    { setHeader() {}, end(value) { bytes = value; } }, err => { throw err || Error(move); });
  return { model: unpackGlb(bytes), clip: readPairedPose(bytes) };
}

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
  return { positions: array(attributes.POSITION), normals: array(attributes.NORMAL), faces: array(indices),
    joints: array(attributes.JOINTS_0), weights: array(attributes.WEIGHTS_0),
    bones: skin.joints.map((id, i) => ({ id, bind: new Matrix4().fromArray(binds, 16 * i) })) };
}

test('Both athletes and their clothing clear the surface of the Unity tatami in every preview', () => {
  for (const { id } of UNITY_PREVIEWS) {
    const { model, clip } = published(id);
    const parts = model.doc.nodes.filter(n => n.mesh !== undefined).map(n => [n.name, mesh(model, n.name)]);
    const last = clip.subframeTimes.length - 1;
    for (const step of [0, 1, 2, 3, 4]) {
      const time = clip.subframeTimes[last * step / 4], world = clip.sample(time);
      for (const [name, { positions, joints, weights, bones }] of parts) {
        // Only world Y is needed for the mat. Include every skinned vertex
        // from both roles, including belt ends, fingers and hair variants.
        const pose = bones.map(b => world[b.id].clone().multiply(b.bind).elements);
        let low = Infinity;
        for (let p = 0, j = 0; p < positions.length; p += 3, j += 4) {
          let y = 0;
          for (let k = j; k < j + 4; k++) if (weights[k]) {
            const m = pose[joints[k]];
            y += weights[k] * (m[1]*positions[p] + m[5]*positions[p+1] + m[9]*positions[p+2] + m[13]);
          }
          low = Math.min(low, y);
        }
        const label = `${id} ${name} at ${time}s has a low point at ${low}m`;
        assert.ok(low >= tatami, label);
        if (id === 'mount' || id === 'closed_guard') {
          const top = id === 'mount' ? 'JQ_Attacker_' : 'JQ_Defender_';
          const bottom = id === 'mount' ? 'JQ_Defender_' : 'JQ_Attacker_';
          if (name === top + 'GiPantsMesh' || name === bottom + 'GiJacket') assert.ok(low < tatami + .015, label);
        }
      }
    }
  }
});

// Identify the same triangles in both rigs using the opening's common Y-up bind space.
// Only the vertex selection uses that reference. Skin the actual published clip.
function patch(mesh, ref, include) {
  const { positions, faces, joints, weights } = mesh;
  assert.equal(positions.length, ref.length);
  const points = Array.from({ length: ref.length / 3 }, (_, i) =>
    include(ref[3 * i], ref[3 * i + 1], ref[3 * i + 2], i) ? new Vector3() : null);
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
    return { triangles, vertices, box };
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
test('Classic keeps the sleeve clear inside the elbow from standing guard to the tightest grip', () => {
  const { positions, normals } = mesh(opening, 'UpperGiJacket');
  for (const [move, keys] of [
    ['standing_stance', [0, 19.5]], ['double_leg', [23, 69.5]],
    ['trap_roll_escape', [0, 64.5]], ['rear_naked_choke', [0, 34, 66.5, 84]],
  ]) {
    const { model, clip } = published(move);
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
      const jacket = mesh(model, role + 'GiJacket');
      const turns = jacket.bones.map(({ id }) => model.doc.nodes[id].name.endsWith('_elbow'));
      assert.equal(turns.filter(Boolean).length, 2);
      for (const [i, bone] of jacket.joints.entries()) {
        if (!turns[bone] || !jacket.weights[i]) continue;
        const x = Math.abs(positions[3 * Math.floor(i / 4)]);
        assert.ok(x > .25 && x < .56, 'shoulder seam and wrist lining stay on their own joints');
      }
      for (const side of [-1, 1]) {
        // Select the external cloth across the bend, leaving out its lining.
        const elbow = patch(jacket, positions, (x, y, z, i) =>
          side*x > .33 && side*x < .56 && (y - 1.415)*normals[3*i+1] + (z + .3925)*normals[3*i+2] > 0);
        for (const key of keys) {
          const world = clip.sample(clip.subframeTimes[4 * key]);
          const pose = jacket.bones.map(({ id, bind }) => world[id].clone().multiply(bind));
          assert.ok(!folded(elbow(pose)), `${move} ${role} side ${side} frame ${key}`);
          if (move === 'standing_stance' && key === 0) {
            // Measure the posed rings in 3D, independent of the camera.
            const width = center => {
              const ring = patch(jacket, positions, x => Math.abs(side*x - center) < .013)(pose);
              let width = 0;
              for (const a of ring.vertices) for (const b of ring.vertices) {
                width = Math.max(width, a.point.distanceTo(b.point));
              }
              return width;
            };
            assert.ok(Math.min(width(.24), width(.28)) > width(.46), 'shoulders and biceps wider than elbows');
          }
        }
      }
    }
  }
});

test('Classic Rear Naked Choke keeps both forearms clear of the shoulders without moving the grip', () => {
  const { model, clip } = published('rear_naked_choke');
  assert.deepEqual(clip.gltf.nodes.find(node => node.name === 'JQ_Pair').translation, [0, tatami, 0]);
  const source = readFileSync(new URL('../public/animations/bjj/rear_naked_choke.glb', import.meta.url));
  const original = readPairedPose(fitLegacyShoulders(source));
  const dressed = readPairedPose(fitLegacyGarments(source, opening, 'rear_naked_choke.glb').bytes);
  assert.deepEqual(clip.subframeTimes, original.subframeTimes);
  const jacket = mesh(model, 'JQ_Defender_GiJacket'), body = mesh(model, 'JQ_Defender_Body');
  const { positions, faces } = mesh(opening, 'UpperGiJacket');
  const skin = mesh(opening, 'UpperBody').positions;

  // Follow both layers from the cuffs to the neckline. The torso occupies
  // the same bind-space band as the shoulder but is a separate panel.
  const edges = Array.from({ length: positions.length / 3 }, () => []);
  for (let i = 0; i < faces.length; i += 3) {
    const [a, b, c] = faces.subarray(i, i+3);
    edges[a].push(b);
    edges[b].push(c);
    edges[c].push(a);
  }
  const sleeve = new Set();
  for (let i = 0; i < edges.length; i++) if (Math.abs(positions[3*i]) > .5) sleeve.add(i);
  for (const i of sleeve) for (const j of edges[i]) sleeve.add(j);
  const arms = [-1, 1].map(side => ({
    side,
    shoulder: patch(jacket, positions, (x,y,z,i) => sleeve.has(i) && side*x > 0 && side*x < .38),
    forearm: patch(jacket, positions, x => side*x > .49),
    wrist: patch(body, skin, x => side*x > .45 && side*x < .7165),
  }));
  const attacker = mesh(model, 'JQ_Attacker_GiJacket');
  const outside = patch(attacker, positions, (x,y,z,i) => sleeve.has(i) && x > .15 && x < .32 && z < -.44);
  const grippingHand = patch(mesh(model, 'JQ_Attacker_Body'), skin, x => x < -.7165);
  assert.deepEqual(body.bones, jacket.bones);
  for (const time of clip.subframeTimes) {
    const world = clip.sample(time), authored = original.sample(time), fitted = dressed.sample(time);
    // The jacket must not drive any joint. The paired contact pass may
    // plant the legs, but both upper bodies must retain the entire grip.
    for (const { joints } of original.gltf.skins) for (const [i, id] of joints.entries()) {
      const label = original.gltf.nodes[id].name + ' at ' + time;
      assert.ok(fitted[id].equals(authored[id]), label);
      if (i < 55) {
        // Adding the shared height before matrix multiplication can round
        // the Y offset differently. All other matrix elements remain exact.
        const actual = world[id].clone();
        assert.ok(Math.abs(actual.elements[13] - authored[id].elements[13] - tatami) < 1e-12, label);
        actual.elements[13] = authored[id].elements[13];
        assert.ok(actual.equals(authored[id]), label);
      }
    }
    const grip = attacker.bones.map(({ id, bind }) => world[id].clone().multiply(bind));
    assert.ok(!intersects(grippingHand(grip), outside(grip)), 'fingers poke through the shoulder at ' + time);
    const pose = jacket.bones.map(({ id, bind }) => world[id].clone().multiply(bind));
    for (const { side, shoulder, forearm, wrist } of arms) {
      const cap = shoulder(pose), label = ' side ' + side + ' at ' + time;
      assert.ok(!intersects(forearm(pose), cap), 'forearm cloth enters the shoulder' + label);
      assert.ok(!intersects(wrist(pose), cap), 'wrist enters the shoulder' + label);
    }
  }
});

for (const move of ['double_leg', 'trap_roll_escape']) {
  test(`Classic ${move} keeps hands and feet clear of their own limbs and cuffs`, () => {
    const { model, clip } = published(move);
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

test('Classic hands and sleeves stay outside their own jacket, legs and opposite arm', () => {
  const jacket = mesh(opening, 'UpperGiJacket').positions;
  const pants = mesh(opening, 'UpperGiPantsMesh').positions;
  const body = mesh(opening, 'UpperBody').positions;
  for (const [move, keys] of [
    ['standing_stance', [0]], ['armbar', [4, 56.5, 76]], ['double_leg', [56, 64, 85.75, 96]],
    ['trap_roll_escape', [32, 68, 104.5]], ['triangle_choke', [28, 52, 72, 108]],
    ['rear_naked_choke', [24, 56, 68.5, 84, 96]],
    ['side_control', [0, 32.5, 65]],
  ]) {
    const { model, clip } = published(move);
    const frames = keys.map(key => clip.sample(clip.subframeTimes[4*key]));
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
      const cloth = mesh(model, role + 'GiJacket'), skin = mesh(model, role + 'Body');
      // Leave out the stitched underarm where the sleeve joins the torso.
      const trunk = [
        patch(cloth, jacket, x => Math.abs(x) < .195),
        patch(skin, body, (x,y) => Math.abs(x) < .19 && y > .85),
        patch(mesh(model, role + 'GiPantsMesh'), pants, () => true),
      ];
      const arms = [-1, 1].map(side => [
        patch(cloth, jacket, x => side*x > .364),
        patch(skin, body, x => side*x > .45),
      ]);
      for (const [i, world] of frames.entries()) {
        const pose = cloth.bones.map(({ id, bind }) => world[id].clone().multiply(bind));
        const targets = trunk.map(part => part(pose));
        for (const side of arms) {
          const parts = side.map(part => part(pose));
          for (const arm of parts) for (const target of targets) {
            assert.ok(!intersects(arm, target), move + ' ' + role + ' self contact at ' + keys[i]);
          }
          targets.push(...parts);
        }
      }
    }
  }
});

test('opponents clear one another at the tightest Classic contacts and during transitions', () => {
  const hand = side => ['Body', x => side * x > .50];
  const sleeve = side => ['GiJacket', x => side * x > .42];
  const shin = side => ['GiPantsMesh', (x, y) => side * x > 0 && y < .55];
  const thigh = side => ['GiPantsMesh', (x, y) => side * x > 0 && y > .45];
  const torso = ['GiJacket', x => Math.abs(x) < .22];
  const ref = new Map();
  // Zero-based key numbers. Fractional keys exercise the player's interpolation.
  const contacts = [
    ['armbar', [10.5, 76], sleeve(1), hand(-1)],
    ['back_control', [47], hand(-1), torso],
    ['closed_guard', [59], shin(-1), shin(1)],
    ['double_leg', [37, 52.5], torso, hand(1)],
    ['grip_fighting', [65], hand(-1), hand(1)],
    ['guard_pass', [0], shin(-1), shin(1)],
    ['mount', [44], shin(-1), shin(1)],
    ['rear_naked_choke', [0, 34, 66.5, 87, 119], torso, torso],
    ['reset_neutral', [13], hand(-1), hand(1)],
    ['side_control', [0], torso, thigh(-1)],
    ['single_leg', [36, 37.5], sleeve(-1), hand(1)],
    ['tap_out', [47], hand(1), torso],
    ['trap_roll_escape', [68, 96.5], torso, torso],
    ['triangle_choke', [29.5, 38.5, 69], shin(1), torso],
  ];
  for (const [move, keys, a, b] of contacts) {
    const { model, clip } = published(move);
    const regions = [a, b].map(([name, filter], i) => {
      if (!ref.has(name)) ref.set(name, mesh(opening, 'Upper' + name).positions);
      const body = mesh(model, (i ? 'JQ_Defender_' : 'JQ_Attacker_') + name);
      const skin = patch(body, ref.get(name), filter);
      return world => skin(body.bones.map(({ id, bind }) => world[id].clone().multiply(bind)));
    });
    for (const key of keys) {
      const world = clip.sample(clip.subframeTimes[4 * key]);
      const [a, b] = regions.map(pose => pose(world));
      assert.ok(!intersects(a, b), `${move} opponent collision at key ${key}`);
    }
  }
});

test('Classic rear choke keeps the sleeve below the chin and the blocking hand on the sleeve', () => {
  const { model, clip } = published('rear_naked_choke');
  const body = mesh(opening, 'UpperBody').positions;
  const jacket = mesh(opening, 'UpperGiJacket').positions;
  const attacker = mesh(model, 'JQ_Attacker_Body');
  const defender = mesh(model, 'JQ_Defender_Body');
  const skull = (x, y) => Math.abs(x) < .12 && y > 1.50;
  const neck = patch(attacker, body, (x, y) => Math.abs(x) < .11 && y > 1.475);
  const supportArm = [
    patch(attacker, body, x => x > .45),
    patch(mesh(model, 'JQ_Attacker_GiJacket'), jacket, x => x > .46),
  ];
  const heads = [attacker, defender].map(m => patch(m, body, skull));
  const chin = patch(defender, body, (x, y, z) =>
    Math.abs(x) < .027 && y > 1.478 && y < 1.53 && z > -.266);
  const jawAndNeck = patch(defender, body, (x, y) => Math.abs(x) < .12 && y > 1.43);
  const arm = patch(mesh(model, 'JQ_Attacker_GiJacket'), jacket, x => x < -.44);
  const hands = patch(defender, body, x => Math.abs(x) > .7165);
  const collar = patch(mesh(model, 'JQ_Defender_GiJacket'), jacket, (x, y) => Math.abs(x) < .18 && y > 1.39);
  for (const key of [0, 33.5, 50, 54, 62, 69, 75.5, 78.75, 79.25, 85, 96, 110, 119]) {
    const world = clip.sample(clip.subframeTimes[4 * key]);
    const [a, b] = [attacker, defender].map(m =>
      m.bones.map(({ id, bind }) => world[id].clone().multiply(bind)));
    const sleeve = arm(a), grip = hands(b), label = ' at key ' + key;
    const throat = neck(a);
    for (const part of supportArm) assert.ok(!intersects(throat, part(a)), 'support arm crosses neck' + label);
    assert.ok(!intersects(heads[0](a), heads[1](b)), 'heads cross' + label);
    assert.ok(!intersects(sleeve, jawAndNeck(b)), 'forearm clips the jaw or neck' + label);
    if (key >= 50) {
      // Measure under the moving chin. The elbow can rise beside the cheek.
      const jaw = chin(b).box;
      const center = (jaw.min.x + jaw.max.x) / 2;
      const across = sleeve.vertices.filter(({ point }) => Math.abs(point.x - center) < .025);
      const top = Math.max(...across.map(({ point }) => point.y));
      assert.ok(top <= jaw.min.y && top >= jaw.min.y - .025, 'sleeve misses the chin line' + label);
    }
    assert.ok(!intersects(sleeve, collar(b)), 'sleeve cuts through lapel' + label);
    assert.ok(!intersects(sleeve, grip), 'grip cuts through sleeve' + label);
    assert.ok(grip.vertices.some(v => sleeve.vertices.some(w => v.point.distanceToSquared(w.point) < .025**2)),
      'blocking hand loses contact' + label);
  }
});
