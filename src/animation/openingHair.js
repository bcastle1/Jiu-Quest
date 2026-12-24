import { BufferAttribute, MathUtils, SkinnedMesh, Vector3 } from 'three';
import { fitOpeningNeck } from './openingNeck.js';

// The mounted study's scalp ellipsoid in glTF bind space (Y up, metres).
export const scalpCenter = new Vector3(0, 1.642, -.332);

// Roots follow the head. Only the length above the scalp can compress.
export function weightOpeningHair(position, joints, weights, portrait = false) {
  for (let i = 0; i < position.length / 3; i++) {
    const x = position[3*i] - scalpCenter.x;
    let y = position[3*i+1] - scalpCenter.y;
    let z = position[3*i+2] - scalpCenter.z;
    // Ease long portrait strands around the nape. Limit their reach both
    // below and behind the head so they stay tucked when it tilts forward.
    if (portrait) {
      if (y < -.10) y = -.10 - .08 * Math.tanh((-.10 - y) / .08);
      if (z < -.12) z = -.12 - .027 * Math.tanh((-.12 - z) / .027);
      if (z < 0) z *= 1 - .30 * MathUtils.smoothstep(-y, .07, .18);
      position[3*i+1] = scalpCenter.y + y;
      position[3*i+2] = scalpCenter.z + z;
    }
    const radius = Math.max(Math.hypot(x / .0955, y / .1245, z / .113), -y / .063);
    let w = Math.min(1, (1 - 1 / Math.max(radius, 1)) / (portrait ? .72 : .85));
    // The fringe meets the other athlete's chin as the head tips up.
    // Let the front strands yield a little further under that pressure.
    if (portrait) {
      const fringe = MathUtils.smoothstep(z, .06, .14) * MathUtils.smoothstep(y, -.04, .02);
      w += .07 * (1-w) * fringe;
    }
    joints.set([54, 0, 0, 0], 4*i);
    weights.set([1-w, w, 0, 0], 4*i);
  }
}

// Custom faces are parented to the animated head. Move just their hair
// cards to the same skin as the native cuts.
export function fitOpeningHair(model) {
  const face = model.getObjectByName('SelectedFighterHead');
  if (!face) return;
  const body = ['UpperBody', 'LowerBody'].map(name => model.getObjectByName(name))
    .find(node => node.skeleton.bones[54] === face.parent);
  if (!body || !body.skeleton.bones[0].name.endsWith('_hair')) return;
  const bind = body.skeleton.boneInverses[54].clone().invert();
  fitOpeningNeck(body, face, bind);
  for (const card of [...face.children]) {
    if (!card.isMesh || !/^FighterGroom\d+$/.test(card.material.name)) continue;
    const geometry = card.geometry;
    geometry.applyMatrix4(bind);
    const { position } = geometry.attributes;
    const joints = new Uint8Array(4 * position.count);
    const weights = new Float32Array(4 * position.count);
    weightOpeningHair(position.array, joints, weights, true);
    geometry.setAttribute('skinIndex', new BufferAttribute(joints, 4));
    geometry.setAttribute('skinWeight', new BufferAttribute(weights, 4));
    const hair = new SkinnedMesh(geometry, card.material);
    hair.name = card.name;
    hair.bind(body.skeleton, body.bindMatrix);
    card.removeFromParent();
    body.parent.add(hair);
  }
}
