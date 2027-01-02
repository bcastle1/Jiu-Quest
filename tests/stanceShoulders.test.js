import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Bone, Matrix4 } from 'three';
import assets from '../src/unreal/stanceAssets.json' with { type: 'json' };
import { UNREAL_STANCES } from '../src/unreal/stances.js';
import { guardSleeves, poseGuard, prepareStandingBelt, standingCamera, standingHairFit } from '../src/unreal/studyPlayer.js';
import { VICTORY_SECONDS, victoryPose } from '../src/unreal/victoryPose.js';
import { crosses, geometry, mesh } from './helpers/studySurface.js';

const frameSize = 67 * 12; // 65 joints plus both eyes, each a 3 x 4 skinning matrix.
function track(id) {
  const path = new URL('../public/assets/study-cast/' + assets.files[id], import.meta.url);
  const data = gunzipSync(readFileSync(path));
  const poses = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  assert.ok(poses.length >= 24 * frameSize && poses.length % frameSize === 0, id);
  assert.ok(poses.every(Number.isFinite), id);
  return poses;
}

// Transform the rig's bind landmarks in Unreal centimetres. Measuring in the
// chest frame keeps a torso lean or a tilted camera from faking a shoulder drop.
function position(frame, joint, x, y, z) {
  return [0, 4, 8].map(row => {
    const i = joint * 12 + row;
    return frame[i] * x + frame[i+1] * y + frame[i+2] * z + frame[i+3];
  });
}

test('the 3D library contains only the active stances and match greeting', () => {
  const choices = UNREAL_STANCES.map(stance => stance.id);
  assert.deepEqual(Object.keys(assets.cards), choices);
  assert.deepEqual(Object.keys(assets.files), [...choices, 'greeting']);
});

test('hair tips follow the correct head in stance cards, paired guards and the greeting', () => {
  const bones = Array.from({ length: 134 }, () => new Bone());
  for (const id of Object.keys(assets.files)) {
    const palette = track(id);
    for (let frame = 0; frame < palette.length / frameSize; frame++) {
      for (const actor of [0, 1]) {
        poseGuard(bones, { palette }, frame, actor, assets.spacing);
        const first = actor * 65;
        assert.ok(bones[first].matrixWorld.equals(bones[first + 54].matrixWorld),
          `${id} frame ${frame} actor ${actor}`);
      }
    }
    if (assets.cards[id]) {
      poseGuard(bones, { palette }, 0, 0, 0);
      assert.ok(bones[0].matrixWorld.equals(bones[54].matrixWorld), id);
    }
  }
});

test('both shoulders slope away from the neck throughout every selectable 3D guard', () => {
  for (const { id } of UNREAL_STANCES) {
    const poses = track(id);
    for (let i = 0; i < poses.length; i += frameSize) {
      const frame = poses.subarray(i, i + frameSize);
      const neck = position(frame, 53, 0, -36.84, 149.05);
      const chestUp = [2, 6, 10].map(k => frame[4 * 12 + k]);
      for (const [clavicle, side] of [[5, 1], [29, -1]]) {
        const root = position(frame, clavicle, side * 3.14, -29.35, 146.53);
        const shoulder = position(frame, clavicle + 1, side * 21.2, -39.24, 142.55);
        const drop = chestUp.reduce((sum, up, axis) => sum + up * (root[axis] - shoulder[axis]), 0);
        const label = id + ' frame ' + i / frameSize + ' clavicle ' + clavicle;
        assert.ok(drop > 6 && drop < 12, label + ' drop ' + drop);
        assert.ok(neck[2] - shoulder[2] > 8, label + ' too close to the ear');
      }
    }
  }
});

test('the fist bump starts and ends on the wrestling pose', () => {
  const greeting = track('greeting');
  const body = track('wrestling').subarray(0, 65 * 12);
  for (const start of [0, greeting.length - frameSize]) {
    assert.deepEqual(greeting.subarray(start, start + body.length), body);
  }
});

test('wrist skin stays under the outer cuff and each folded sleeve stays clear of its upper arm', () => {
  const bones = Array.from({ length: 134 }, () => new Bone());
  const wrists = mesh('body', { drape: true, select: x => Math.abs(x) > 62.8 });
  const cuffs = mesh('jacket', { drape: true, select(x, y, z, i, indices, v) {
    if (Math.abs(x) < 58) return false;
    // Inward-facing lining overlaps the skin to seal the opening. Only
    // test the outer cloth, using its normals relative to the forearm.
    let outward = 0;
    for (let k = 0; k < 3; k++) {
      const j = indices[i+k]*13;
      outward += (v[j+1]+39.24)*v[j+4] + (v[j+2]-142.547)*v[j+5];
    }
    return outward > 0;
  } });
  const arms = [1,-1].map(sign => [
    mesh('jacket', { drape: true, select: x => sign*x > 57 }),
    mesh('jacket', { drape: true, select: x => sign*x < 41 }),
  ]);
  for (const id of Object.keys(assets.files)) {
    const palette = track(id);
    for (let f = 0; f < palette.length/frameSize; f++) {
      poseGuard(bones, { id, palette }, f, 0, assets.spacing, (_, m, base, offset, pressure) => {
        const frame = m.subarray(base, base+frameSize);
        wrists.skin(frame);
        cuffs.skin(frame, pressure);
        assert.ok(!crosses(wrists, cuffs), `${id} frame ${f}: wrist through cuff`);
        for (const [forearm, upper] of arms) {
          forearm.skin(frame, pressure);
          upper.skin(frame, pressure);
          assert.ok(!crosses(forearm, upper), `${id} frame ${f}: folded sleeve overlap`);
        }
      });
    }
  }
});

test('the standing belt and rank tape clear the jacket and thighs, including the salute', () => {
  const targets = ['jacket', 'pants', 'body'].map(name => mesh(name, { drape: true }));
  const belt = ['belt', 'stripe-1', 'stripe-2', 'stripe-3', 'stripe-4'].map(name => {
    const { v, count } = geometry(name);
    const positions = new Float32Array(count*3), normals = new Float32Array(count*3);
    for (let i = 0; i < count; i++) {
      positions.set([v[i*13], -v[i*13+1], v[i*13+2]], 3*i);
      normals.set([v[i*13+3], -v[i*13+4], v[i*13+5]], 3*i);
    }
    return { part: mesh(name), positions, pose: prepareStandingBelt(positions, normals) };
  });
  function check(label, frame, pressure) {
    for (const target of targets) target.skin(frame, pressure);
    for (const { part, positions, pose } of belt) {
      pose(frame, 0);
      part.skin(frame, null, null, positions);
      for (const target of targets) {
        assert.ok(!crosses(part, target), `${label}, ${part.name} crosses ${target.name}`);
      }
    }
  }
  for (const id of Object.keys(assets.files)) {
    const poses = track(id);
    for (let start = 0; start < poses.length; start += frameSize) {
      check(id + ' ' + start/frameSize, poses.subarray(start, start+frameSize), guardSleeves(id));
    }
  }
  const boxing = track('boxing');
  for (let i = 0; i <= VICTORY_SECONDS*assets.fps; i++) {
    check('victory ' + i, victoryPose(boxing, i/assets.fps));
  }
});

test('loose hair clears the raised collar and hands in every guard and greeting', () => {
  const jacket = mesh('jacket', { drape: true });
  const hands = mesh('body', { drape: true, select: x => Math.abs(x) > 57 });
  const styles = ['curly-bob', 'messy-bob', 'straight-bangs', 'layered-bob', 'braided-updo', 'updo-buns'];
  const hair = styles.map(style => mesh('hair-' + style));
  for (const id of Object.keys(assets.files)) {
    const poses = track(id);
    const fits = styles.map(style => standingHairFit(style, id));
    for (let start = 0; start < poses.length; start += frameSize) {
      const frame = poses.subarray(start, start + frameSize);
      jacket.skin(frame, guardSleeves(id));
      hands.skin(frame);
      const head = new Matrix4().set(...frame.subarray(54*12, 55*12), 0, 0, 0, 1);
      for (const [i, part] of hair.entries()) {
        const tips = fits[i] ? head.clone().multiply(fits[i]) : head;
        for (let j = 0; j < 12; j++) frame[j] = tips.elements[4*(j%4) + Math.floor(j/4)];
        part.skin(frame);
        assert.ok(!crosses(part, jacket) && !crosses(part, hands), id + ' ' + part.name + ' frame ' + start/frameSize);
      }
    }
  }
});

test('both standing cameras keep every guard and greeting clear of the edges', () => {
  const parts = ['body', 'jacket', 'pants', 'hair-braided-updo', 'hair-updo-buns']
    .map(name => mesh(name, { drape: true }));
  const tan = Math.tan(18.5 * Math.PI / 180);
  const views = ['front', 'side'].map(view => {
    const [x,y,z,d,yaw,pitch] = standingCamera(view);
    return { view, x,y,z,d, cy:Math.cos(yaw), sy:Math.sin(yaw), cp:Math.cos(pitch), sp:Math.sin(pitch) };
  });
  for (const id of Object.keys(assets.files)) {
    const poses = track(id);
    for (let start = 0; start < poses.length; start += frameSize) {
      const frame = poses.subarray(start, start + frameSize);
      frame.copyWithin(0, 54 * 12, 55 * 12); // stance hair follows the head
      for (const part of parts) {
        part.skin(frame, guardSleeves(id));
        const p = part.points;
        // Each role can use any guard. The 16:9 phone view is narrower
        // than desktop at the same vertical field of view.
        for (const {view,x,y,z,d,cy,sy,cp,sp} of views) for (const side of [1,-1]) {
          for (let i = 0; i < p.length; i += 3) {
            const dx = side*p[i]-x, dy = side*(p[i+1]-assets.spacing)-y, dz = p[i+2]-2.75-z;
            const forward = dx*cy + dy*sy;
            const halfHeight = tan*(d - forward*cp - dz*sp);
            const extent = Math.max(Math.abs(dz*cp - forward*sp), Math.abs(dx*sy - dy*cy)*9/16);
            if (!(extent < .96*halfHeight)) {
              assert.fail(`${id} ${view} frame ${start/frameSize}, side ${side}, ${part.name} at edge`);
            }
          }
        }
      }
    }
  }
});
