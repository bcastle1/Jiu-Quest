import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Vector3 } from 'three';
import { sleeveContacts } from '../src/unreal/sleeveBend.js';
import { wristContacts } from '../src/unreal/wristVolume.js';
import { crosses, load, mesh, touches } from './helpers/studySurface.js';

const slug = 'americana-armlock';
const table = name => readFileSync(
  new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/' + name + 'Contacts.inl', import.meta.url), 'utf8');
const pressure = sleeveContacts(table('Sleeve'), slug);
const volume = wristContacts(table('Wrist'), slug);

// Select the skin carried by each digit. Only the last thumb segment can
// satisfy the contact test, so a floating thumb with its base on the gi fails.
function digit(first, last = first) {
  return mesh('body', {
    select(x, y, z, i, indices, v, joints) {
      let weight = 0;
      for (let k = i; k < i + 3; k++) {
        const p = indices[k];
        for (let j = 0; j < 4; j++) {
          const bone = joints[p*26 + 14 + j];
          if (bone >= first && bone <= last) weight += v[p*13 + 9 + j];
        }
      }
      return weight / 3 > 0.5;
    },
  });
}

// Compare the two tips around the moving forearm, ignoring the difference
// in their positions along it. An opposed thumb can also touch the wrist.
function sameSide(pose, tip, index) {
  const joint = (bone, x, y) => new Vector3(...[0, 4, 8].map(row => {
    const j = bone*12 + row;
    return pose[j]*x + pose[j+1]*y + pose[j+2]*142.54689 + pose[j+3];
  }));
  const wrist = joint(8, 70.64873, -39.24);
  const axis = joint(7, 46.30115, -40).sub(wrist).normalize();
  const radial = part => part.refit(part.root).getCenter(new Vector3()).sub(wrist).projectOnPlane(axis);
  return radial(tip).dot(radial(index)) > 0;
}

// The pinning thumb stays seated from the first frame. The other hand threads
// under the arm before settling on the lead's wrist.
for (const [hand, actor, first, target] of [
  [8, 1, 0, 'the opponent’s left wrist'],
  [32, 0, 80, 'the lead’s own left wrist'],
]) {
  test('Americana keeps a monkey grip on ' + target + ' through the finish', () => {
    const data = load('take-' + slug), frames = data.readUInt32LE(8);
    assert.equal(frames, 120);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + frames*16, frames*134*12);
    const thumb = digit(hand + 17, hand + 19), tip = digit(hand + 19);
    const index = digit(hand + 1, hand + 3), indexTip = digit(hand + 3);
    const fingers = [indexTip, ...[7, 15, 11].map(offset => digit(hand + offset))];
    const wrist = mesh('body', { select: x => x > 65 && x < 76 });
    const cuff = mesh('jacket', { drape: true, select: (x, y, z) => x > 59 && z > 120 });
    for (let f = first; f < frames; f++) {
      const lead = poses.subarray(f*134*12), captured = lead.subarray(actor*65*12);
      const label = 'frame ' + f + ' on ' + target;
      for (const part of [thumb, tip, index, indexTip]) part.skin(lead, pressure[f]?.[0], volume[f]?.[0]);
      for (const part of [wrist, cuff]) part.skin(captured, pressure[f]?.[actor], volume[f]?.[actor]);
      assert.ok(!crosses(thumb, wrist) && !crosses(thumb, cuff), label + ' thumb crossed skin or sleeve');
      assert.ok(!crosses(thumb, index), label + ' thumb crossed index finger');
      assert.ok(sameSide(captured, tip, indexTip), label + ' thumb opposed the fingers');
      assert.ok(touches(tip, index, 0.8), label + ' thumb separated from the index finger');
      assert.ok(touches(tip, wrist, 0.2) || touches(tip, cuff, 0.2), label + ' thumb lost contact');
      // Once the figure four closes, all four fingertips of each hand
      // must stay at the captured wrist even as the forearm lifts.
      if (f >= 80) {
        for (const [i, pad] of fingers.entries()) {
          if (pad !== indexTip) pad.skin(lead, pressure[f]?.[0], volume[f]?.[0]);
          assert.ok(touches(pad, wrist, 0.4), label + ' finger ' + (i + 1) + ' lost contact');
        }
      }
    }
  });
}
