import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { wristContacts } from '../src/unreal/wristVolume.js';
import { sleeveContacts } from '../src/unreal/sleeveBend.js';
import { crosses, load, mesh } from './helpers/studySurface.js';

test('folded arms and fingers clear the wearer’s head, gi and limbs in close contact', () => {
  const table = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/SleeveContacts.inl', import.meta.url), 'utf8');
  const grips = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/WristContacts.inl', import.meta.url), 'utf8');
  const leftHand = mesh('body', { select: x => x > 62 });
  const rightHand = mesh('body', { select: x => x < -62 });
  const jacket = select => mesh('jacket', { drape: true, select });
  // The shoulder joins the torso and the lining surrounds the wrist. Test
  // the free sleeve against the trunk and the fingers against the upper arm.
  const left = jacket((x, y, z) => x > 23 && z > 120);
  const right = jacket((x, y, z) => x < -23 && z > 120);
  const forearms = jacket(x => Math.abs(x) > 41);
  const trunk = jacket(x => Math.abs(x) < 14);
  const fingers = mesh('body', { select: x => x < -74 });
  const feet = mesh('body', { select: (x, y, z) => z < 50 });
  const pose = new Float32Array(67*12);

  for (const [slug, frame, actor, a, b, contact] of [
    ['headlock-escape-2', 48, 0, leftHand, rightHand, 'clasped wrists'],
    ['kimura-guard', 81, 0, leftHand, rightHand, 'left fingers and right wrist'],
    ['straight-armlock-mount', 133, 0, leftHand, rightHand, 'right fingers and left wrist'],
    ['triangle-choke', 64, 0, fingers, right, 'right fingers and upper sleeve'],
    ['triangle-choke', 186, 1, right, mesh('face-original'), 'right sleeve and face'],
    ['straight-armlock-guard', 96, 1, left, right, 'crossed sleeves'],
    ['straight-armlock-mount', 187, 0, left, mesh('pants'), 'left elbow and shin'],
    ['trap-roll-escape', 102, 0, forearms, trunk, 'elbow and chest'],
    ['kimura-guard', 212, 0, forearms, trunk, 'forearm and hem'],
    ['rear-takedown', 96, 0, right, feet, 'right forearm and foot'],
  ]) {
    const data = load('take-' + slug), count = data.readUInt32LE(8);
    const offset = data.byteOffset + 104 + count*16 + frame*134*48;
    const pair = new Float32Array(data.buffer, offset, 134*12);
    pose.set(pair.subarray(actor*65*12, (actor+1)*65*12));
    pose.set(pair.subarray((130+2*actor)*12, (132+2*actor)*12), 65*12);
    const pressure = sleeveContacts(table, slug)[frame]?.[actor];
    const volume = wristContacts(grips, slug)[frame]?.[actor];
    a.skin(pose, pressure, volume);
    b.skin(pose, pressure, volume);
    assert.ok(!crosses(a, b), `${slug} frame ${frame} actor ${actor} crossed ${contact}`);
  }
});
