import { Matrix4, Vector3 } from 'three';

// Unreal centimetres, Z up. The opening of the boxing take supplies the
// balanced footing, closed hands, eye direction and fitted garment transforms.
export const VICTORY_SECONDS = 4;
const rad = Math.PI / 180;
const X = a => new Matrix4().makeRotationX(a * rad);
const Y = a => new Matrix4().makeRotationY(a * rad);
const Z = a => new Matrix4().makeRotationZ(a * rad);
const point = (x, y, z) => new Vector3(x, y, z);
const rotation = m => new Matrix4().extractRotation(m);

function place(turn, src, dst) {
  return turn.setPosition(dst.clone().sub(src.clone().applyMatrix4(turn)));
}

function ease(t, start, finish) {
  const u = Math.max(0, Math.min(1, (t - start) / (finish - start)));
  return u*u*(3 - 2*u);
}

export function victoryPose(boxing, time) {
  const bind = Array.from({ length: 67 }, (_, i) =>
    new Matrix4().set(...boxing.subarray(i*12, i*12+12), 0, 0, 0, 1));
  const pose = bind.slice();
  const t = Math.min(VICTORY_SECONDS, Math.max(0, time));
  const breathe = Math.sin(2 * Math.PI * t / 2.65);
  const rise = ease(t, .13, .86), settle = ease(t, .88, 1.38);
  const coil = ease(t, 1.55, 2.12), drive = ease(t, 2.12, 2.48);
  const relax = ease(t, 2.49, 3.18), pump = coil - drive;
  const lift = rise - .16 * settle - .26 * pump + .10 * (drive - relax);
  const twist = -9 + 5 * rise + 10 * pump - 4 * (drive - relax);
  const pelvis = point(0, -37, 91.907).applyMatrix4(bind[1]);
  const torso = place(Z(twist).multiply(X(5 + 12*lift + breathe)), pelvis, pelvis);
  const turn = (slot, delta) => { pose[slot] = delta.clone().multiply(bind[slot]); };
  for (const slot of [2, 3, 4]) turn(slot, torso);

  // Lead the lift with the eyes. Let the neck share the nod, then look
  // back toward the crowd as the fist comes to rest.
  const neck = point(0, -36.84, 149.047).applyMatrix4(pose[53]);
  const nod = -5 + 19*ease(t, .02, .62) - 5*settle - 7*pump + 3*(drive - relax);
  const gaze = 8 - 12*ease(t, .11, 1.13) + 9*coil - 6*ease(t, 2.24, 3.42);
  const neckDelta = place(Z((twist+gaze)/2).multiply(X((nod + 5 + 12*lift)/2)), neck, neck.clone().applyMatrix4(torso));
  turn(53, neckDelta);
  const head = point(0, -34.44, 156.977).applyMatrix4(bind[54]);
  const headDelta = place(Z(gaze).multiply(X(nod)), head, head.clone().applyMatrix4(neckDelta));
  for (const slot of [54, 65, 66]) turn(slot, headDelta);

  for (const sign of [1, -1]) {
    const arm = sign > 0 ? 6 : 30;
    const lead = sign > 0;
    const up = lead ? ease(t, .14, .87) : ease(t, .26, 1.04);
    const shrug = up - .14*settle - (lead ? .57 : .10)*pump;
    const root = point(sign*3.14, -29.35, 146.527).applyMatrix4(bind[arm-1]);
    const shoulder = point(sign*21.2012, -39.24, 142.547).applyMatrix4(bind[arm]);
    const elbow = point(sign*46.3012, -40, 142.547);
    const collar = place(Y(-sign * 26*shrug).multiply(rotation(torso)), root, root.clone().applyMatrix4(torso));
    turn(arm-1, collar);

    // Swing the humerus in the shoulder socket. Flex the elbow in the
    // rotated arm plane so the hand, knuckles and thumb stay together.
    const elevation = lead
      ? -53 + 113*up - 9*settle - 81*pump + 12*(drive-relax)
      : -57 + 98*up - 12*settle - 7*pump;
    const forward = 61 - 56*up + (lead ? 56 : 6)*pump;
    const bend = lead ? 116 - 85*up + 13*settle + 74*pump - 18*(drive-relax)
                      : 118 - 66*up + 14*settle + 6*pump;
    const roll = 35 + 16*up - (lead ? 12 : 3)*pump;
    const upper = Z(twist + sign*forward).multiply(Y(-sign*elevation)).multiply(X(roll));
    const delta = place(upper.clone().multiply(rotation(bind[arm]).transpose()), shoulder, shoulder.clone().applyMatrix4(collar));
    turn(arm, delta);
    const pivot = elbow.clone().applyMatrix4(pose[arm]);
    // Turn the left palm toward the crowd, returning to the same -12° guard on the windup.
    const wrist = lead ? 70*up - 82*pump : 85*up;
    const forearm = fraction => upper.clone().multiply(Z(sign*bend*fraction)).multiply(X(wrist*fraction));
    const current = elbow.clone().applyMatrix4(bind[arm+1]);
    const distal = place(forearm(1).multiply(rotation(bind[arm+1]).transpose()), current, pivot);
    // gi_bends.py reserves three slots for each elbow and another three
    // for each knee. The latter remain attached to the planted legs.
    const cloth = [arm+6, arm+10, arm+14];
    for (let slot=arm+1; slot<=arm+21; slot++) {
      if (slot !== arm+18 && !cloth.includes(slot)) turn(slot, distal);
    }
    cloth.forEach((slot, i) => { pose[slot] = place(forearm((i+1)/4), elbow, pivot); });
  }

  const palette = new Float32Array(67*12);
  pose.forEach(({ elements }, i) => {
    for (let k=0; k<3; k++) for (let j=0; j<4; j++) palette[i*12 + 4*k + j] = elements[4*j+k];
  });
  return palette;
}
