// Give one actor a photographed head on their existing animated head joint.
// The wrapper shares the original GLB and face asset as external binary buffers,
// including their animation, fitted skin weights, materials and textures.
import { Box3, Color, MathUtils, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { readPairedPose } from './readPairedPose.mjs';
import { animationSkinTone } from '../src/unreal/animationCast.js';
import { onRankBar } from '../src/unreal/studyBelt.js';

export function unpackGlb(bytes) {
  const length = bytes.readUInt32LE(12);
  return { doc: JSON.parse(bytes.subarray(20, 20 + length)), offset: 28 + length, bytes };
}

export function jsonGlb(doc) {
  const json = Buffer.from(JSON.stringify(doc));
  const padded = (json.length + 3) & ~3;
  const data = Buffer.alloc(20 + padded, 32);
  data.write('glTF'); data.writeUInt32LE(2, 4); data.writeUInt32LE(data.length, 8);
  data.writeUInt32LE(padded, 12); data.write('JSON', 16); json.copy(data, 20);
  return data;
}

function accessor(source, id, components) {
  const { doc, bytes, offset } = source, a = doc.accessors[id], v = doc.bufferViews[a.bufferView];
  const unit = {5121:1, 5123:2, 5125:4, 5126:4}[a.componentType];
  const start = offset + (v.byteOffset || 0) + (a.byteOffset || 0);
  const address = (vertex, axis) => start + vertex * (v.byteStride || unit * components) + axis * unit;
  function get(vertex, axis = 0) {
    const at = address(vertex, axis);
    if (a.componentType === 5126) return bytes.readFloatLE(at);
    return bytes.readUIntLE(at, unit);
  }
  function set(vertex, axis, value) {
    const at = address(vertex, axis);
    if (a.componentType === 5126) bytes.writeFloatLE(value, at);
    else bytes.writeUIntLE(value, at, unit);
  }
  return { get, set, count: a.count, unit };
}

function trimBody(source, body, bone) {
  const { doc } = source, skin = doc.skins[body.skin], joint = skin.joints.indexOf(bone);
  const ib = accessor(source, skin.inverseBindMatrices, 16);
  const local = new Matrix4().fromArray(Array.from({length:16}, (_,i) => ib.get(joint,i)));
  const part = doc.meshes[body.mesh].primitives[0], attr = part.attributes;
  const pos = accessor(source, attr.POSITION, 3), joints = accessor(source, attr.JOINTS_0, 4);
  const weights = accessor(source, attr.WEIGHTS_0, 4), triangles = accessor(source, part.indices, 1);
  const aboveCollar = new Uint8Array(pos.count), point = new Vector3();
  for (let v = 0; v < pos.count; v++) {
    let weight = 0;
    for (let k = 0; k < 4; k++) if (joints.get(v,k) === joint) weight += weights.get(v,k);
    if (weight < 0.025) continue;
    point.set(pos.get(v,0),pos.get(v,1),pos.get(v,2)).applyMatrix4(local);
    aboveCollar[v] = point.y > -0.049 + 0.10 * point.z;
  }
  const output = Buffer.alloc(triangles.count * triangles.unit);
  let count = 0;
  for (let t = 0; t < triangles.count; t += 3) {
    const a = triangles.get(t), b = triangles.get(t+1), c = triangles.get(t+2);
    if (aboveCollar[a] && aboveCollar[b] && aboveCollar[c]) continue;
    for (const index of [a,b,c]) output.writeUIntLE(index, count++ * triangles.unit, triangles.unit);
  }
  if (count === triangles.count || !count) throw Error('The body has no recognizable head/neck boundary.');
  return { bytes:output.subarray(0,count * triangles.unit), count, part };
}

function rolePrefix(role, orbit) {
  if (!['lead','other'].includes(role)) throw Error('Unknown athlete role: '+role);
  return orbit ? (role==='lead' ? 'Upper' : 'Lower') : (role==='lead' ? 'JQ_Attacker_' : 'JQ_Defender_');
}

function bindPose(source, doc, skin) {
  const original = accessor(source, skin.inverseBindMatrices, 16);
  const inverseBinds = skin.joints.map((_,i) =>
    new Matrix4().fromArray(Array.from({length:16}, (_,c) => original.get(i,c))));
  const jointIndex = name => {
    const i=skin.joints.findIndex(id => doc.nodes[id].name.toLowerCase().match(new RegExp('(?:^|_)'+name+'$')));
    if (i < 0) throw Error('Missing anatomical landmark: '+name);
    return i;
  };
  const origin = i => new Vector3().setFromMatrixPosition(inverseBinds[i].clone().invert());
  return { inverseBinds, jointIndex, origin };
}

// Fit the shared browser copy before making Classic and personalized wrappers.
// The paired GLBs have different rest orientations. Measure along each limb
// in bind space, in metres from its joint. The outer limits feather the fit
// back to the authored cloth before the shoulder, hips or cuffs.
function fitGarmentBend(source, garment, chain, [start, from, to, end]) {
  const { doc } = source;
  for (const node of doc.nodes.filter(node => node.name?.endsWith(garment))) {
    const { jointIndex, origin } = bindPose(source, doc, doc.skins[node.skin]);
    const attr = doc.meshes[node.mesh].primitives[0].attributes;
    const pos = accessor(source, attr.POSITION, 3), joints = accessor(source, attr.JOINTS_0, 4);
    const weights = accessor(source, attr.WEIGHTS_0, 4), point = new Vector3();
    if (doc.accessors[attr.WEIGHTS_0].componentType !== 5126) throw Error('Expected float garment weights');
    for (const side of ['l', 'r']) {
      const [upper, lower, tip] = chain.map(name => jointIndex(name + '_' + side));
      const pivot = origin(lower), axis = origin(tip).sub(origin(upper)).normalize();
      for (let i = 0; i < pos.count; i++) {
        const d = point.set(pos.get(i,0), pos.get(i,1), pos.get(i,2)).sub(pivot).dot(axis);
        if (d <= start || d >= end) continue;
        // Both legs occupy this band. A few inner knee vertices have a
        // stray weight from the opposite calf. Keep only the owning limb.
        let above = 0, below = 0;
        for (let k = 0; k < 4; k++) {
          const bone = joints.get(i,k), w = weights.get(i,k);
          if (bone === upper) above += w;
          if (bone === lower) below += w;
        }
        if (above + below < .5) continue;
        if (above + below < .99) throw Error('Ambiguous garment weights at ' + node.name);
        const fade = MathUtils.smoothstep(d,start,from) * MathUtils.smoothstep(-d,-end,-to);
        const b = MathUtils.lerp(below, MathUtils.smoothstep(d,from,to), fade);
        // Unity expects the largest influence first.
        joints.set(i,0,b > .5 ? lower : upper);
        joints.set(i,1,b > .5 ? upper : lower);
        joints.set(i,2,0);
        joints.set(i,3,0);
        weights.set(i,0,Math.max(b,1-b));
        weights.set(i,1,Math.min(b,1-b));
        weights.set(i,2,0);
        weights.set(i,3,0);
      }
    }
  }
}

export function fitLegacyElbows(source) {
  fitGarmentBend(source, 'GiJacket', ['upperarm','lowerarm','hand'], [-.11,-.085,.075,.08]);
}

export function fitLegacyKnees(source) {
  // The wider trouser leg needs more room to turn. Bias the blend slightly
  // toward the thigh so the planted knee in Double Leg stays above the mat.
  fitGarmentBend(source, 'GiPantsMesh', ['thigh','calf','foot'], [-.175,-.14,.11,.145]);
}

// Mark whole sleeve panels, including the lining at the base of the neck.
// Fit the neckline and the upper sleeves independently where they overlap.
const sleevesByOpening = new WeakMap();
function openingSleeves(opening, { pos, indices }) {
  if (sleevesByOpening.has(opening)) return sleevesByOpening.get(opening);
  const parent = Uint32Array.from({length: pos.count}, (_, i) => i);
  function root(i) {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  }
  for (let t = 0; t < indices.count; t += 3) {
    const panel = root(indices.get(t));
    parent[root(indices.get(t+1))] = panel;
    parent[root(indices.get(t+2))] = panel;
  }
  const sleeves = new Set();
  for (let i = 0; i < pos.count; i++) if (Math.abs(pos.get(i)) > .5) sleeves.add(root(i));
  const mask = Uint8Array.from(parent, (_, i) => Number(sleeves.has(root(i))));
  sleevesByOpening.set(opening, mask);
  return mask;
}

function garmentPart(model, name) {
  const { doc } = model, node = doc.nodes.find(n => n.name === name);
  const skin = doc.skins[node.skin], primitive = doc.meshes[node.mesh].primitives[0];
  const attrs = primitive.attributes;
  const { inverseBinds, jointIndex } = bindPose(model, doc, skin);
  const joints = accessor(model, attrs.JOINTS_0, 4), weights = accessor(model, attrs.WEIGHTS_0, 4);
  const bones = skin.joints.map(id => doc.nodes[id].name.replace(/^Upper_/, ''));
  // The opening reuses the legacy root slot for hair. It is interchangeable
  // on the transferred surfaces only if none of their vertices use it.
  if (doc.nodes[skin.joints[0]].name === 'Upper_hair') {
    for (let i = 0; i < joints.count; i++) for (let k = 0; k < 4; k++) {
      if (joints.get(i,k) === 0 && weights.get(i,k) !== 0) throw Error('Hair weight on ' + name);
    }
    bones[0] = 'root';
  }
  return {
    spine: inverseBinds[jointIndex('spine_03')],
    indices: accessor(model, primitive.indices, 1),
    bones,
    bounds: doc.accessors[attrs.POSITION], pos: accessor(model, attrs.POSITION, 3),
    normal: accessor(model, attrs.NORMAL, 3), tangent: accessor(model, attrs.TANGENT, 4),
    joints, weights,
  };
}

function transferWeights(ref, target, i) {
  // Unity expects the largest influence first.
  const order = [0,1,2,3].sort((a,b) => ref.weights.get(i,b) - ref.weights.get(i,a));
  order.forEach((slot,k) => {
    target.joints.set(i,k,ref.joints.get(i,slot));
    target.weights.set(i,k,ref.weights.get(i,slot));
  });
}

function withUpdatedBounds(source) {
  const bytes = Buffer.concat([jsonGlb(source.doc), source.bytes.subarray(source.offset - 8)]);
  bytes.writeUInt32LE(bytes.length, 8);
  return unpackGlb(bytes);
}

// In the held rear choke the seated defender's loose ends hang 41 mm
// through the mat. Take up the slack between the knot and the rank panel.
// The panel and all four stripes move together, preserving their spacing.
function fitSeatedBelt(source) {
  for (const end of ['Belt', 'BeltStripe_1', 'BeltStripe_2', 'BeltStripe_3', 'BeltStripe_4']) {
    const { pos, bounds } = garmentPart(source, 'JQ_Defender_' + end);
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.get(i, 1);
      pos.set(i, 1, y + .044 * (1 - MathUtils.smoothstep(y, .11, .245)));
      low = Math.min(low, pos.get(i, 1));
      high = Math.max(high, pos.get(i, 1));
    }
    bounds.min[1] = low;
    bounds.max[1] = high;
  }
}

// Both athletes share triangle indices, but their bind poses can be rotated
// differently. Identify the stripe end once on the matching upright model.
export function fitLegacyRankPanels(source, opening, name) {
  if (name === 'rear_naked_choke.glb') fitSeatedBelt(source);
  const { doc } = source;
  const mesh = name => doc.meshes[doc.nodes.find(n => n.name === name).mesh];
  const reference = garmentPart(opening, 'UpperBelt');
  const belt = mesh('JQ_Attacker_Belt').primitives[0];
  const tape = mesh('JQ_Attacker_BeltStripe_1').primitives[0];
  const faces = accessor(source, belt.indices, 1);
  const cloth = [], panel = [];
  const onPanel = i => onRankBar(reference.pos.get(i), 100 * reference.pos.get(i, 1));
  if (faces.count !== reference.indices.count) throw Error('Incompatible belt geometry');
  for (let i = 0; i < faces.count; i += 3) {
    const tri = [faces.get(i), faces.get(i+1), faces.get(i+2)];
    if (tri.some((id, k) => reference.indices.get(i+k) !== id)) throw Error('Incompatible belt topology');
    (tri.every(onPanel) ? panel : cloth).push(...tri);
  }
  if (!panel.length || !cloth.length) throw Error('Missing rank panel or belt cloth');
  [...cloth, ...panel].forEach((id, i) => faces.set(i, 0, id));

  // Split a draw at a triangle boundary without duplicating vertices,
  // skin weights or animation tracks. Each stripe stays one skinned mesh:
  // its BeltStripe edge controls visibility and its two broad faces are ivory.
  function split(indices, count) {
    const part = doc.accessors[indices], { unit } = accessor(source, indices, 1);
    const tail = doc.accessors.push({ ...part, count: part.count-count,
      byteOffset: (part.byteOffset || 0) + count*unit }) - 1;
    part.count = count;
    return tail;
  }
  const panelIndices = split(belt.indices, cloth.length);
  if (doc.accessors[tape.indices].count !== 36) throw Error('Incompatible belt stripe');
  const edgeIndices = split(tape.indices, 12);
  for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
    const material = (name, color) => doc.materials.push({
      name: role + name, doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [...new Color(color).toArray(), 1], metallicFactor: 0, roughnessFactor: .75 },
    }) - 1;
    const clothMesh = mesh(role + 'Belt'), part = clothMesh.primitives[0];
    if (part.indices !== belt.indices) throw Error('Expected shared belt indices');
    clothMesh.primitives.push({ ...part, indices: panelIndices, material: material('RankPanel', 0x121212) });
    const ivory = material('RankTape', 0xf5e8d5);
    for (let i = 1; i <= 4; i++) {
      const stripe = mesh(role + 'BeltStripe_' + i), face = stripe.primitives[0];
      if (face.indices !== tape.indices) throw Error('Expected shared stripe indices');
      stripe.primitives.push({ ...face, indices: edgeIndices });
      face.material = ivory;
    }
  }
  return withUpdatedBounds(source);
}

// Copy the shaped sleeve from the orbit export into each legacy bind pose.
// Keep the original elbow weights and wrist lining in these two-bone rigs.
export function fitLegacyUpperArms(source, opening) {
  const ref = garmentPart(opening, 'UpperGiJacket'), sleeves = openingSleeves(opening, ref);
  const point = new Vector3(), previous = new Vector3(), normal = new Vector3(), tangent = new Vector3();
  const read = (point, stream, i) => point.set(stream.get(i), stream.get(i,1), stream.get(i,2));
  for (const prefix of ['JQ_Attacker_', 'JQ_Defender_']) {
    const target = garmentPart(source, prefix + 'GiJacket');
    const bind = target.spine.clone().invert().multiply(ref.spine);
    const box = new Box3();
    for (let i = 0; i < target.pos.count; i++) {
      read(previous, target.pos, i);
      const d = Math.abs(ref.pos.get(i));
      // Carry the folds across the elbow, stopping before the wrist lining.
      if (sleeves[i] && d > .13 && d < .506) {
        read(point, ref.pos, i).applyMatrix4(bind);
        if (point.distanceTo(previous) > .03) throw Error('Incompatible upper sleeve');
        read(normal, ref.normal, i).transformDirection(bind);
        read(tangent, ref.tangent, i).transformDirection(bind).projectOnPlane(normal).normalize();
        for (let k = 0; k < 3; k++) {
          target.pos.set(i,k,point.getComponent(k));
          target.normal.set(i,k,normal.getComponent(k));
          target.tangent.set(i,k,tangent.getComponent(k));
        }
        read(previous, target.pos, i);
      }
      box.expandByPoint(previous);
    }
    target.bounds.min = box.min.toArray();
    target.bounds.max = box.max.toArray();
  }
  return withUpdatedBounds(source);
}

// The legacy clips share the opening's jacket and upper chest vertex order,
// but each fighter has a different bind pose. Transfer the fitted neckline
// through the upper spine, keeping the full head for Classic and trimBody.
export function fitLegacyCollars(source, opening) {
  const point = new Vector3(), previous = new Vector3();
  for (const garment of ['GiJacket', 'Body']) {
    const ref = garmentPart(opening, 'Upper' + garment);
    const jacket = garment === 'GiJacket';
    const sleeves = jacket && openingSleeves(opening, ref);
    for (const prefix of ['JQ_Attacker_', 'JQ_Defender_']) {
      const target = garmentPart(source, prefix + garment);
      if (ref.bones.some((name,i) => name !== target.bones[i])) throw Error('Incompatible collar skeleton');
      const bind = target.spine.clone().invert().multiply(ref.spine);
      const box = new Box3();
      for (let i = 0; i < target.pos.count; i++) {
        previous.set(target.pos.get(i), target.pos.get(i,1), target.pos.get(i,2));
        const x = ref.pos.get(i), y = ref.pos.get(i,1), z = ref.pos.get(i,2);
        // Opening coordinates are Y-up metres. Its extra cuff rings are
        // appended after the original body and never enter the neckline.
        // Follow the raised sides around the nape without copying the back panel.
        const nape = y > 1.47 && z > -.48;
        const inside = jacket ? !sleeves[i] && Math.abs(x) < .12 && y > 1.28 && (z > -.39 || nape)
          : Math.abs(x) < .08 && y > 1.24 && y < 1.495 && z > -.34;
        if (inside) {
          point.set(x,y,z).applyMatrix4(bind);
          const distance = point.distanceTo(previous);
          if (distance > .04) throw Error('Incompatible collar geometry');
          // Preserve the original floats where the difference is rounding noise.
          if (distance > .000001) {
            for (let k = 0; k < 3; k++) target.pos.set(i,k,point.getComponent(k));
          }
          if (jacket) transferWeights(ref, target, i);
          previous.set(target.pos.get(i), target.pos.get(i,1), target.pos.get(i,2));
        }
        box.expandByPoint(previous);
      }
      target.bounds.min = box.min.toArray();
      target.bounds.max = box.max.toArray();
    }
  }
  // The collar can be the highest point of a jacket. Publish the updated
  // bounds in the GLB as well as the Classic and custom wrappers.
  return withUpdatedBounds(source);
}

// Apply after the neckline and upper-arm shape. Transfer both sides of the
// armhole seam, the jacket, belt and trousers in each actor's bind frame.
// The legacy elbows and knees retain their original two-joint chains.
export function fitLegacyShouldersAndHips(source, opening) {
  const read = (v, field, i) => v.set(field.get(i), field.get(i,1), field.get(i,2));
  function write(v, field, i) {
    for (let k = 0; k < 3; k++) field.set(i,k,v.getComponent(k));
  }
  const point = new Vector3(), original = new Vector3(), normal = new Vector3(), tangent = new Vector3();
  for (const name of ['GiJacket','GiPantsMesh','Belt']) {
    const ref = garmentPart(opening, 'Upper' + name), jacket = name === 'GiJacket';
    const sleeves = jacket && openingSleeves(opening, ref);
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
      const target = garmentPart(source, role + name);
      if (ref.pos.count < target.pos.count || ref.bones.some((n,i) => n !== target.bones[i])) {
        throw Error('Incompatible garment rig for ' + role + name);
      }
      const bind = target.spine.clone().invert().multiply(ref.spine);
      const bounds = new Box3();
      for (let i = 0; i < target.pos.count; i++) {
        read(point, ref.pos, i);
        const x = Math.abs(point.x), { y, z } = point;
        // Copy the fitted surfaces once, including the folds over the belt.
        // The hanging stripes are below the fitted band. Keep the original
        // joint weights so the belt and jacket follow each legacy waist.
        const torso = y > .83 && y < 1.33 && x < .24 && (!jacket || !sleeves[i]);
        // fitLegacyCuffs transfers the ankle rings below 27 cm. Copy the
        // trouser legs up through the seat in the same pass as the waistband.
        const leg = name === 'GiPantsMesh' && y >= .27 && y <= .83;
        if (torso || leg) {
          const inset = point.applyMatrix4(bind).distanceTo(read(original, target.pos, i));
          if (inset > (torso ? .045 : .035)) throw Error('Incompatible ' + name + ' geometry');
          if (inset > 1e-6) write(point, target.pos, i);
          read(normal, ref.normal, i).transformDirection(bind);
          read(tangent, ref.tangent, i).transformDirection(bind).projectOnPlane(normal).normalize();
          write(normal, target.normal, i);
          write(tangent, target.tangent, i);
        }
        bounds.expandByPoint(read(original, target.pos, i));
        if (name === 'Belt') continue;
        // The underarm extends behind the lapel. Follow the connected sleeve
        // all the way in and include the overlapping chest panel beside it.
        if (jacket && x < .33 && (sleeves[i] || (x > .12 && y > 1.26 && z < -.27))) {
          if (!torso && point.applyMatrix4(bind).distanceTo(original) > .001) {
            throw Error('Incompatible shoulder geometry');
          }
          // The shaped upper arm already has the fitted normal and UV tangent.
          // Its skin weights still need to follow the rest of the shoulder.
          if (!torso && (!sleeves[i] || x <= .13)) {
            read(normal, ref.normal, i).transformDirection(bind);
            read(tangent, target.tangent, i).projectOnPlane(normal).normalize();
            write(normal, target.normal, i);
            write(tangent, target.tangent, i);
          }
        } else if (y < .69 || y > .962) continue;
        transferWeights(ref, target, i);
      }
      target.bounds.min = bounds.min.toArray();
      target.bounds.max = bounds.max.toArray();
    }
  }
  return withUpdatedBounds(source);
}

// Correct the extreme folds in the browser copies of these two 30 fps takes.
// Work on their private rotation tracks before computing the cuff midpoints.
// Keep each wrist and ankle pivot, digit articulation and the paired clock.
function fitLegacyCuffMotion(source, name) {
  const doubleLeg = name === 'double_leg.glb';
  if (!doubleLeg && name !== 'trap_roll_escape.glb') return [];
  const clip = readPairedPose(source.bytes);
  const { joint } = clip.actor('JQ_Attacker');
  const frames = clip.times.map(clip.sample);
  const animation = source.doc.animations[0];
  const up = new Vector3(0, 1, 0);
  const position = m => new Vector3().setFromMatrixPosition(m);
  const rotation = m => new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(m)).normalize();

  function turn(node, from, to, fit) {
    const channel = animation.channels.find(c => c.target.node === node && c.target.path === 'rotation');
    const { output } = animation.samplers[channel.sampler];
    const track = accessor(source, output, 4);
    if (track.count !== frames.length || to >= track.count ||
        animation.channels.some(c => c !== channel && c.sampler === channel.sampler) ||
        animation.samplers.some((s, i) => i !== channel.sampler && s.output === output)) {
      throw Error('Expected a private rotation per frame for ' + name);
    }
    const read = i => new Quaternion(track.get(i), track.get(i,1), track.get(i,2), track.get(i,3)).normalize();
    const first = read(from), last = read(to);
    // Walk back from the untouched recovery. q and -q describe the same
    // rotation, but a sign change can make a component interpolator spin.
    let next = last;
    for (let i = to; i >= from; i--) {
      const q = fit(i, read(i), first, last);
      if (q.dot(next) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      q.toArray().forEach((v, k) => track.set(i, k, v));
      next = q;
    }
  }

  if (doubleLeg) {
    // Carry the hands through the drive in forearm space. Ease towards
    // neutral between the last clean reach and the recovery on each side.
    for (const [side, from, to, degrees] of [['l', 39, 71, 76], ['r', 42, 67, -51]]) {
      const hand = joint('hand_' + side);
      const neutral = new Quaternion().fromArray(source.doc.nodes[hand].rotation).normalize();
      turn(hand, from, to, (i, q, first, last) => {
        const t = (i - from) / (to - from);
        return q.copy(first).slerp(last, t).slerp(neutral, .46 * Math.sin(Math.PI * t) ** 2);
      });
      // Turn the toes out as the knees drop. Yaw about the mat normal
      // keeps the original sole height even while the shins lean forward.
      const calf = joint('calf_' + side);
      turn(joint('foot_' + side), 17, 80, (i, q) => {
        const planted = MathUtils.smoothstep(i, 17, 41) * (1 - MathUtils.smoothstep(i, 65, 80));
        const axis = up.clone().applyQuaternion(rotation(frames[i][calf]).invert());
        return q.premultiply(new Quaternion().setFromAxisAngle(axis, MathUtils.degToRad(degrees) * planted));
      });
    }
    // The trailing ankle twists far enough to fold the exposed shin.
    return [57];
  }

  // The trapping foot originally turns sole-up through the shin. Follow
  // the ball of the foot along the mat with a level sole, then release
  // into the authored roll. Local +Y runs from the ankle to the ball.
  const foot = joint('foot_r'), ball = joint('ball_r'), calf = joint('calf_r');
  const pitch = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), MathUtils.degToRad(90 + 18.5));
  turn(foot, 0, 55, (i, q) => {
    const world = frames[i];
    const aim = position(world[ball]).sub(position(world[foot]));
    const toeIn = .64 * (1 - MathUtils.smoothstep(i, 13, 39));
    const yaw = new Quaternion().setFromAxisAngle(up, Math.atan2(aim.x, aim.z) - toeIn);
    const planted = rotation(world[calf]).invert().multiply(yaw).multiply(pitch);
    return q.slerp(planted, 1 - MathUtils.smoothstep(i, 36, 55));
  });
  return [57, 62];
}

// A linear blend of rotations over 120 degrees loses half the joint width
// or more. Add intermediate turns at the same pivot for those bends.
function limbTurns(source, doc, data, skin, roll, fitSleeves, fitShoulder) {
  const clip = doc.animations[0], turns = new Map(), shins = new Map(), elbows = new Map();
  const bind = doc.accessors[skin.inverseBindMatrices];
  const matrices = [data[bind.bufferView]];
  for (const tip of (fitSleeves ? [7, 31, 8, 32, 57, 62] : [8, 32, 57, 62])) {
    const id = skin.joints[tip], node = doc.nodes[id];
    const channel = clip.channels.find(c => c.target.node === id && c.target.path === 'rotation');
    const sampler = clip.samplers[channel.sampler], track = accessor(source, sampler.output, 4);
    const rest = new Quaternion().fromArray(node.rotation).normalize();
    const keys = Array.from({length:track.count}, (_,i) =>
      new Quaternion(track.get(i),track.get(i,1),track.get(i,2),track.get(i,3)).normalize());
    const follow = roll.includes(tip);
    const elbow = tip === 7 || tip === 31;
    if (!elbow && !follow && !keys.some(q => q.angleTo(rest) > 2*Math.PI/3)) continue;
    function animate(helper, path, curve) {
      const values = new Float32Array(curve.flatMap(q => q.toArray()));
      const bufferView = doc.bufferViews.push({buffer:0}) - 1;
      data.push(Buffer.from(values.buffer));
      const type = path === 'rotation' ? 'VEC4' : 'VEC3';
      const output = doc.accessors.push({bufferView, componentType:5126, count:keys.length, type}) - 1;
      const index = clip.samplers.push({...sampler,output}) - 1;
      clip.channels.push({sampler:index,target:{node:helper,path}});
    }

    function shoulderFit() {
      // In Rear Naked Choke the wrist comes within 4 cm of the shoulder.
      // The upper sleeve yields along the inside of the bend. Rotate into
      // that plane and back so only its thickness compresses, not its width.
      const upper = skin.joints[tip-1], name = doc.nodes[upper].name;
      const frame = doc.nodes.push({ name:name + '_pressure' }) - 1;
      const cloth = doc.nodes.push({ name:name + '_sleeve' }) - 1;
      doc.nodes[upper].children.push(frame);
      doc.nodes[frame].children = [cloth];
      const axis = new Vector3(0,1,0);
      const angles = [], shifts = [], scales = [];
      for (const q of keys) {
        const forearm = axis.clone().applyQuaternion(q);
        const normal = forearm.clone().add(axis).normalize();
        // The bisector's Y component is cos(half the elbow bend).
        // Start gathering at 132 degrees and reach full pressure at 172.
        const load = MathUtils.clamp((.405 - normal.y) / .335, 0, 1);
        const along = forearm.clone().sub(axis).normalize();
        shifts.push(normal.multiplyScalar(-.085 * load).addScaledVector(along, .022 * load));
        scales.push(new Vector3(1, 1, 1 - .46 * load));
        angles.push(new Quaternion().setFromAxisAngle(axis, Math.atan2(forearm.x, forearm.z)));
      }
      animate(frame, 'translation', shifts);
      animate(frame, 'rotation', angles);
      animate(frame, 'scale', scales);
      animate(cloth, 'rotation', angles.map(q => q.clone().invert()));
      matrices.push(matrices[0].subarray((tip-1)*64,tip*64));
      return skin.joints.push(cloth) - 1;
    }

    function add(suffix, curve) {
      const helper = doc.nodes.push({ name:node.name + suffix, rotation:node.rotation, translation:node.translation }) - 1;
      doc.nodes[skin.joints[tip-1]].children.push(helper);
      matrices.push(matrices[0].subarray(tip*64,(tip+1)*64));
      animate(helper, 'rotation', curve);
      return skin.joints.push(helper) - 1;
    }

    if (elbow) {
      // The cloth turns halfway between the two bones. Compress the fabric
      // across the bend, leaving the length along the local Y axis intact.
      const tight = keys.some(q => q.angleTo(rest) > MathUtils.degToRad(130));
      const joint = add('_elbow', keys.map(q => rest.clone().slerp(q, .5)));
      const width = tight ? .86 : .93;
      doc.nodes[skin.joints[joint]].scale = [width, 1, width];
      elbows.set(tip, { joint, tight, shoulder:fitShoulder ? shoulderFit() : null });
      continue;
    }

    // The exposed shin can twist inside the pant leg. Project the foot's
    // rotation onto the calf axis so the skin follows that twist without
    // moving the knee, pant hem, or ankle. Blend only the remaining bend.
    let base;
    if (follow) {
      const axis = new Vector3().fromArray(node.translation).normalize();
      const inverse = rest.clone().invert();
      base = keys.map(q => {
        const delta = q.clone().multiply(inverse);
        const v = new Vector3(delta.x, delta.y, delta.z).projectOnVector(axis);
        return new Quaternion(v.x, v.y, v.z, delta.w).normalize().multiply(rest);
      });
      shins.set(tip - 1, add('_roll', base));
    }
    turns.set(tip, add('_cuff', keys.map((q,i) => (base ? base[i] : rest).clone().slerp(q,.5))));
  }
  bind.count = skin.joints.length;
  data[bind.bufferView] = Buffer.concat(matrices);
  return { turns, shins, elbows };
}

function sleeveWeights(opening, ref, target, elbows) {
  // The opening's bind pose is common to both roles. Extend the transition
  // up the biceps for the deepest bends. Keep the wrist lining on its own rig.
  const sleeves = openingSleeves(opening, ref);
  for (let i = 0; i < sleeves.length; i++) {
    if (!sleeves[i]) continue;
    const x = ref.pos.get(i), d = Math.abs(x) - .4630115;
    const lower = x > 0 ? 7 : 31;
    const { joint, tight, shoulder } = elbows.get(lower);
    const t = Math.abs(d) / (d < 0 ? (tight ? .21 : .175) : .0965);
    if (t >= 1 && (shoulder == null || d >= 0)) continue;
    const k = tight ? .65 : .34;
    const blend = t >= 1 ? 1 : t * (1 - k + k*t*t);
    const influences = [];
    let arm = 0;
    for (let slot = 0; slot < 4; slot++) {
      const bone = target.joints.get(i, slot), weight = target.weights.get(i, slot);
      if (bone === lower || bone === lower - 1) arm += weight;
      else if (weight) influences.push({ bone, weight });
    }
    if (shoulder != null && d < 0) {
      if (!arm) continue;
      // Only the left wrist closes against the shoulder seam. Feather the
      // cap into the pressed sleeve, keeping the neckline on the clavicle.
      const clavicle = influences.find(v => v.bone === lower - 2);
      if (clavicle && x > 0) {
        const part = .72 * MathUtils.smoothstep(x, .09, .16) * clavicle.weight;
        arm += part;
        clavicle.weight -= part;
      }
    }
    // Unity accepts four weights, largest first.
    influences.push({ bone:d < 0 ? (shoulder ?? lower - 1) : lower, weight:arm * blend },
      { bone:joint, weight:arm * (1 - blend) });
    influences.sort((a,b) => b.weight - a.weight);
    const sum = influences.slice(0,4).reduce((total, v) => total + v.weight, 0);
    for (let slot = 0; slot < 4; slot++) {
      target.joints.set(i, slot, influences[slot]?.bone ?? 0);
      target.weights.set(i, slot, (influences[slot]?.weight ?? 0) / sum);
    }
  }
}

function cuffWeights(ref, target, i, { turns, shins }) {
  const influences = [0,1,2,3].map(k => ({joint:ref.joints.get(i,k), weight:ref.weights.get(i,k)}));
  const b = influences.find(v => v.weight && turns.has(v.joint));
  const a = b && influences.find(v => v.weight && v.joint === b.joint - 1);
  if (a) {
    // Split the two weights at their midpoint. Keep every digit influence.
    const small = a.weight < b.weight ? a : b;
    const large = small === a ? b : a;
    large.weight -= small.weight;
    small.weight *= 2;
    small.joint = turns.get(b.joint);
  }
  for (const v of influences) if (shins.has(v.joint)) v.joint = shins.get(v.joint);
  influences.sort((a,b) => b.weight - a.weight).forEach(({joint,weight},k) => {
    target.joints.set(i,k,joint);
    target.weights.set(i,k,weight);
  });
}

// The opening extends the cut skin along each forearm and shin. Its added
// rings need longer body streams, new triangles and the same lining shadows
// for each actor. Keep the legacy materials, skeletons and animation views.
function extendLegacyCuffs(source, opening, roll, fitSleeves, rearChoke) {
  const { bytes, offset } = source, doc = structuredClone(source.doc), turns = new Map();
  const data = doc.bufferViews.map(v => bytes.subarray(offset + (v.byteOffset || 0),
    offset + (v.byteOffset || 0) + v.byteLength));
  function stream(id) {
    const a = opening.doc.accessors[id], v = opening.doc.bufferViews[a.bufferView];
    if (v.byteStride || a.byteOffset) throw Error('Expected a packed opening stream');
    const start = opening.offset + (v.byteOffset || 0);
    return opening.bytes.subarray(start, start + v.byteLength);
  }
  function primitive(gltf, name) {
    const node = gltf.nodes.find(n => n.name === name);
    return gltf.meshes[node.mesh].primitives[0];
  }
  for (const name of ['Body', 'GiJacket', 'GiPantsMesh']) {
    const ref = primitive(opening.doc, 'Upper' + name);
    const shadow = ref.attributes.COLOR_0;
    const bufferView = doc.bufferViews.push({ buffer:0, target:34962 }) - 1;
    data.push(stream(shadow));
    const color = doc.accessors.push({ ...opening.doc.accessors[shadow], bufferView }) - 1;
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
      const target = primitive(doc, role + name);
      if (name === 'Body') {
        const actor = doc.nodes.find(n => n.name === role + name);
        const ankles = role === 'JQ_Attacker_' ? roll : [];
        const fitShoulder = rearChoke && role === 'JQ_Defender_';
        turns.set(role, limbTurns(source, doc, data, doc.skins[actor.skin], ankles, fitSleeves, fitShoulder));
        const indices = doc.accessors[target.indices];
        const triangles = opening.doc.accessors[ref.indices];
        if (indices.componentType !== triangles.componentType) throw Error('Incompatible body indices');
        indices.count = triangles.count;
        data[indices.bufferView] = stream(ref.indices);
        for (const [key,id] of Object.entries(target.attributes)) {
          const a = doc.accessors[id], r = opening.doc.accessors[ref.attributes[key]];
          if (a.type !== r.type || a.componentType !== r.componentType || a.count >= r.count ||
              a.byteOffset || doc.bufferViews[a.bufferView].byteStride) throw Error('Incompatible body stream ' + key);
          const original = data[a.bufferView];
          data[a.bufferView] = Buffer.concat([original, stream(ref.attributes[key]).subarray(original.length)]);
          a.count = r.count;
        }
      }
      target.attributes.COLOR_0 = color;
    }
  }

  // Preserve accessor IDs and re-align all binary views, including images.
  let length = 0;
  for (const [i,v] of doc.bufferViews.entries()) {
    v.byteOffset = length;
    v.byteLength = data[i].length;
    length += (v.byteLength + 3) & ~3;
  }
  doc.buffers[0].byteLength = length;
  const binary = Buffer.alloc(8 + length);
  binary.writeUInt32LE(length);
  binary.write('BIN\0',4);
  data.forEach((chunk,i) => chunk.copy(binary, 8 + doc.bufferViews[i].byteOffset));
  return { doc, bytes:binary, offset:8, turns };
}

// The attacker leans into the defender's back. In this take both torso
// panels are stationary in bind space. Take up the slack under the chest
// and between the belts instead of pulling the athletes out of their hold.
function fitChokeJacket(target, i, point, attacker, sleeveToBind) {
  const { x, y, z } = point;
  const ease = MathUtils.smoothstep;
  function offset(x, y, z) {
    if (sleeveToBind) {
      // Let the outer left sleeve round over the gripping fingertips.
      // Use the opening's sleeve coordinates, as for the elbow blend.
      const u = (x - .213) / .067, v = (y - 1.403) / .078;
      return -.042 * Math.exp(-u*u - v*v) * ease(-z, .38, .47);
    }
    if (!attacker) {
      return .025 * ease(y, .3, .46) * (1 - ease(y, .54, .65)) * ease(-z, -.02, .024);
    }
    const waist = .2 * ease(y, .31, .46);
    const chest = (.42 + .18 * ease(x, .11, .20)) * ease(y, .51, .63);
    // The held grip presses the lapel against the upper back. Gather
    // only this front panel, leaving the shoulders and belt in place.
    const lapel = .04 * ease(x, -.12, -.02) * ease(-x, -.24, -.15) *
      ease(y, .28, .38) * ease(-y, -.64, -.54) * ease(z, -.18, -.07);
    return -(waist + chest) * (1 - ease(y, .72, .82)) * Math.max(0, z + .11) - lapel;
  }
  const shift = offset(x, y, z);
  if (Math.abs(shift) < 1e-7) return;
  target.pos.set(i, 2, target.pos.get(i,2) + shift);
  // Apply the local depth gradient to tangents, and its inverse transpose
  // to normals, so the weave and folds follow the adjusted cloth.
  const h = 1e-5;
  const gradient = new Vector3(
    offset(x+h,y,z) - offset(x-h,y,z),
    offset(x,y+h,z) - offset(x,y-h,z),
    offset(x,y,z+h) - offset(x,y,z-h),
  ).multiplyScalar(.5 / h);
  if (sleeveToBind) gradient.applyMatrix3(sleeveToBind);
  for (const field of [target.normal, target.tangent]) {
    const v = new Vector3(field.get(i), field.get(i,1), field.get(i,2));
    if (field === target.normal) v.addScaledVector(gradient, -v.z / (1 + gradient.z));
    else v.z += v.dot(gradient);
    v.normalize();
    for (let k = 0; k < 3; k++) field.set(i,k,v.getComponent(k));
  }
}

export function fitLegacyCuffs(source, opening, name, { fitSleeves = false } = {}) {
  const roll = fitLegacyCuffMotion(source, name);
  const rearChoke = fitSleeves && name === 'rear_naked_choke.glb';
  const fitted = extendLegacyCuffs(source, opening, roll, fitSleeves, rearChoke);
  const point = new Vector3(), normal = new Vector3(), tangent = new Vector3();
  const read = (v, field, i) => v.set(field.get(i), field.get(i,1), field.get(i,2));
  for (const name of ['Body', 'GiJacket', 'GiPantsMesh']) {
    const ref = garmentPart(opening, 'Upper' + name);
    const sleeves = rearChoke && name === 'GiJacket' && openingSleeves(opening, ref);
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
      const target = garmentPart(fitted, role + name);
      if (target.pos.count !== ref.pos.count || ref.bones.some((n,i) => n !== target.bones[i])) {
        throw Error('Incompatible cuff rig on ' + role + name);
      }
      const originalCount = garmentPart(source, role + name).pos.count;
      const bind = target.spine.clone().invert().multiply(ref.spine);
      const attacker = role === 'JQ_Attacker_';
      const sleeveToBind = sleeves && attacker && new Matrix3().getNormalMatrix(bind);
      const bounds = new Box3();
      for (let i = 0; i < ref.pos.count; i++) {
        read(point, ref.pos, i);
        // Y-up metres in the opening. Stop before the fingers and toes.
        const x = Math.abs(point.x), y = point.y;
        if (i >= originalCount || (x > .50 && x < .75) || (y > .01 && y < .27)) {
          point.applyMatrix4(bind);
          read(normal, ref.normal, i).transformDirection(bind);
          read(tangent, ref.tangent, i).transformDirection(bind).projectOnPlane(normal).normalize();
          for (let k = 0; k < 3; k++) {
            target.pos.set(i,k,point.getComponent(k));
            target.normal.set(i,k,normal.getComponent(k));
            target.tangent.set(i,k,tangent.getComponent(k));
          }
          // The opening has different cloth controls at the elbows and
          // knees. Transfer the single-bone rims, keeping legacy bends.
          if (name === 'Body') cuffWeights(ref, target, i, fitted.turns.get(role));
          else if (ref.weights.get(i) === 1) transferWeights(ref, target, i);
        }
        if (sleeves && !sleeves[i]) {
          fitChokeJacket(target, i, read(point, target.pos, i), attacker);
        } else if (sleeveToBind && x < .46) {
          fitChokeJacket(target, i, read(point, ref.pos, i), attacker, sleeveToBind);
        }
        bounds.expandByPoint(read(point, target.pos, i));
      }
      if (fitSleeves && name === 'GiJacket') {
        sleeveWeights(opening, ref, target, fitted.turns.get(role).elbows);
      }
      target.bounds.min = bounds.min.toArray();
      target.bounds.max = bounds.max.toArray();
    }
  }
  return withUpdatedBounds(fitted);
}

function fitAthleteSkin(source, doc, body, append) {
  const skin = doc.skins[body.skin];
  const { inverseBinds, jointIndex, origin } = bindPose(source, doc, skin);

  // GLBs use different rest axes. Measure the lateral, vertical and depth
  // directions on this actor before fitting the skin, jacket, pants and belt.
  const left=origin(jointIndex('thigh_l')), right=origin(jointIndex('thigh_r'));
  const knees=origin(jointIndex('calf_l')).lerp(origin(jointIndex('calf_r')),.5);
  const lateral=left.clone().sub(right).normalize();
  const up=left.clone().lerp(right,.5).sub(knees).normalize();
  const depth=new Vector3().crossVectors(lateral,up).normalize();
  up.crossVectors(depth,lateral).normalize();
  const basis=new Matrix4().makeBasis(lateral,up,depth);
  const axesInverse=basis.clone().transpose();

  // Ease the added width from the hips through the waist and upper thighs.
  // Keep the native front/back depth so hands resting on the gi stay visible.
  for (const [name,width] of [
    ['pelvis',1.075], ['spine_01',1.032], ['spine_02',1.012],
    ['thigh_l',1.026], ['thigh_r',1.026],
  ]) {
    const i=jointIndex(name), pivot=origin(i);
    const shape=new Matrix4().makeTranslation(pivot.x,pivot.y,pivot.z)
      .multiply(basis).multiply(new Matrix4().makeScale(width,1,1)).multiply(axesInverse)
      .multiply(new Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z));
    inverseBinds[i].multiply(shape);
  }
  const data=Buffer.alloc(inverseBinds.length*64);
  inverseBinds.forEach((m,i) => m.elements.forEach((v,k) => data.writeFloatLE(v,i*64+k*4)));
  const view=doc.bufferViews.push({buffer:1,byteOffset:append(data),byteLength:data.length})-1;
  skin.inverseBindMatrices=doc.accessors.push({bufferView:view,componentType:5126,count:inverseBinds.length,type:'MAT4'})-1;

  // Authored animations key all three native wrist channels, including scale.
  // This child adds a fixed scale after those channels. Palm and finger joints
  // now move together as a hand around the exact same animated wrist position.
  for (const side of ['l','r']) {
    const i=jointIndex('hand_'+side), wrist=doc.nodes[skin.joints[i]];
    const fitted=doc.nodes.push({name:wrist.name+'_fitted',scale:[.92,.92,.92],children:[...(wrist.children??[])]})-1;
    wrist.children=[fitted];
    skin.joints[i]=fitted;
  }
}

// The selected native head is optional when only the other role's body needs a fit.
export function prepareCast(source, originalUrl, role, orbit = false, fittedRoles = []) {
  const {doc} = source, template = structuredClone(doc), parts = [];
  let length=0, head=null;
  function append(bytes) {
    const pad=(4-length%4)%4;
    if (pad) { parts.push(Buffer.alloc(pad)); length+=pad; }
    const start=length;
    parts.push(bytes);
    length+=bytes.length;
    return start;
  }
  template.buffers=[{uri:originalUrl,byteLength:source.bytes.length}];
  for (const view of template.bufferViews) view.byteOffset = (view.byteOffset || 0) + source.offset;
  if (role != null) {
    const prefix=rolePrefix(role,orbit), body=doc.nodes.find(n => n.name === prefix+'Body');
    head=doc.skins[body.skin].joints.find(i => /(?:^|_)Head$/.test(doc.nodes[i].name));
    if (head===undefined) throw Error('The athlete has no head joint.');
    const trimmed=trimBody(source,body,head);
    const view=template.bufferViews.push({buffer:1,byteOffset:append(trimmed.bytes),byteLength:trimmed.bytes.length,target:34963})-1;
    const indices=template.accessors[trimmed.part.indices];
    template.meshes[body.mesh].primitives[0].indices=template.accessors.push({
      bufferView:view,componentType:indices.componentType,count:trimmed.count,type:'SCALAR',
    })-1;
    for (const n of template.nodes) {
      if (n.name?.startsWith(prefix) && /(?:Hair(?:Crew|Long|Mohawk|Slick|Spikes)|Crew|Slick|Eyes|Brows)$/.test(n.name)) {
        delete n.mesh; delete n.skin;
      }
    }
  }
  for (const fittedRole of new Set(fittedRoles)) {
    const prefix=rolePrefix(fittedRole,orbit);
    fitAthleteSkin(source, template, template.nodes.find(n=>n.name===prefix+'Body'), append);
  }
  if (length) template.buffers.push({uri:'',byteLength:length});
  const joints = Object.fromEntries(['lead','other'].map(key=>{
    const body = doc.nodes.find(n=>n.name===rolePrefix(key,orbit)+'Body');
    return [key,doc.skins[body.skin].joints.find(id=>/(?:^|_)head$/i.test(doc.nodes[id].name))];
  }));
  return { template, head, role, orbit, joints, collar:Buffer.concat(parts,length) };
}

// Skin and eyes occupy contiguous triangles in the native face mesh. Keep the
// same texture and vertices, giving the eyes their own untinted material.
const eyeStarts = new WeakMap();
function eyeStart(face) {
  if (!eyeStarts.has(face)) {
    const primitive = face.doc.meshes[0].primitives[0];
    const index = accessor(face, primitive.indices, 1);
    const uv = accessor(face, primitive.attributes.TEXCOORD_0, 2);
    let first = 0;
    while (first < index.count && uv.get(index.get(first),1) < .88) first += 3;
    if (!first || first === index.count) throw Error('Selected head has no separate eye UV region.');
    eyeStarts.set(face,first);
  }
  return eyeStarts.get(face);
}

function addGeometry(doc, model, uri) {
  const src = model.doc, buffer = doc.buffers.push({ uri, byteLength:model.bytes.length }) - 1;
  const view = doc.bufferViews.length, accessor = doc.accessors.length;
  for (const row of src.bufferViews) doc.bufferViews.push({...row,buffer,byteOffset:model.offset+(row.byteOffset||0)});
  for (const row of src.accessors) doc.accessors.push({...row,bufferView:view+row.bufferView});
  return { view, accessor };
}

export function fitFace({template, head, role, orbit, joints}, face, faceUrl, collarUrl, appearance) {
  const d = structuredClone(template);
  if (d.buffers[1]) d.buffers[1].uri = collarUrl;
  if (appearance) {
    // Only selected layers are instantiated by the 3D reader. The shared
    // wrapper keeps neutral renders free of optional textures and draws.
    const layers = [];
    for (const [index,art] of appearance.layers.entries()) {
      if (!art) { layers.push(null); continue; }
      const slot = index === 0 ? appearance.playerRole : appearance.playerRole === 'lead' ? 'other' : 'lead';
      const prefix = orbit ? 'JQ_Cast_' : rolePrefix(slot,false);
      layers.push({
        joint:joints[slot], prefix, classic:art.classic, texture:art.texture, model:art.url,
        bytes:art.model.bytes.length, views:art.model.doc.bufferViews.map(v=>({...v,byteOffset:art.model.offset+(v.byteOffset||0)})),
        accessors:art.model.doc.accessors, primitive:art.model.doc.meshes[0].primitives[0],
        reference:art.classic ? '30251E' : animationSkinTone(appearance.id).slice(1),
      });
    }
    d.extras = {...d.extras, jiuquestFacialHair:layers};
  }
  if (face == null && head == null) return jsonGlb(d);
  if (face == null || head == null) throw Error('The cast head must match the prepared actor.');
  const asset = face.doc;
  const {view, accessor:ac} = addGeometry(d,face,faceUrl);
  const images = d.images.length, tex = d.textures.length, mat = d.materials.length;
  for (const i of asset.images) d.images.push({...i,bufferView:view+i.bufferView});
  for (const t of asset.textures) d.textures.push({source:images+t.source});
  for (const m of asset.materials) {
    const pbr = structuredClone(m.pbrMetallicRoughness);
    pbr.baseColorTexture.index += tex;
    d.materials.push({...m,pbrMetallicRoughness:pbr});
  }
  const primitives = asset.meshes[0].primitives.map(p=>({
    indices:ac+p.indices, material:mat+p.material,
    attributes:Object.fromEntries(Object.entries(p.attributes).map(([k,v])=>[k,ac+v])),
  }));
  const prefix = orbit ? 'JQ_Cast_' : rolePrefix(role,false);
  if (appearance) {
    const skin = primitives[0], indices = d.accessors[skin.indices], first = eyeStart(face);
    const width = indices.componentType === 5125 ? 4 : 2;
    const eye = d.accessors.push({...indices,byteOffset:(indices.byteOffset||0)+first*width,count:indices.count-first})-1;
    skin.indices = d.accessors.push({...indices,count:first})-1;
    primitives.push({...skin,indices:eye});
    skin.material = d.materials.push({...d.materials[skin.material],name:prefix+'Skin_Ref_'+animationSkinTone(appearance.id).slice(1)})-1;
  }
  const mesh = d.meshes.push({name:'SelectedFighterHead',primitives}) - 1;
  const node = d.nodes.push({name:'SelectedFighterHead',mesh}) - 1;
  (d.nodes[head].children ??= []).push(node);
  return jsonGlb(d);
}
