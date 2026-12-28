import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Matrix4, Quaternion } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import { sleeveContacts } from '../src/unreal/sleeveBend.js';
import { wristContacts } from '../src/unreal/wristVolume.js';
import { crosses, load, mesh, touches } from './helpers/studySurface.js';

const takes = Object.keys(assets).filter(key => key.startsWith('take-'));
const table = name => readFileSync(
  new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/' + name + 'Contacts.inl', import.meta.url), 'utf8');

function sequence(key) {
  const bytes = load(key);
  const count = bytes.readUInt32LE(8);
  assert.equal(bytes.readFloatLE(12), 24);
  return new Float32Array(bytes.buffer, bytes.byteOffset + 104 + count*16, count*134*12);
}

test('palm turns stay continuous across catches and releases at 24 fps', () => {
  const matrix = new Matrix4();
  const previous = new Quaternion(), current = new Quaternion();
  for (const key of takes) {
    const m = sequence(key);
    for (const hand of [8, 32, 73, 97]) {
      for (let row = 0; row < m.length; row += 134*12) {
        const i = row + hand*12;
        matrix.set(m[i], m[i+1], m[i+2], 0, m[i+4], m[i+5], m[i+6], 0,
          m[i+8], m[i+9], m[i+10], 0, 0, 0, 0, 1);
        current.setFromRotationMatrix(matrix).normalize();
        if (row) {
          const turn = previous.angleTo(current) * 180 / Math.PI;
          assert.ok(turn < 40, `${key} hand ${hand} frame ${row/(134*12)} turned ${turn} degrees`);
        }
        previous.copy(current);
      }
    }
  }
});

test('Americana seats the palm and all four finger pads on the left wrist through the finish', () => {
  const m = sequence('take-americana-armlock');
  // Select the inward surface of each contact patch by its bind normal
  // and skin weights. A single grazing fingertip used to pass this test.
  const contact = bone => mesh('body', {
    select(x, y, z, i, indices, vertices, joints) {
      if (x > -73 || (bone === 32 && x < -81.5)) return false;
      let nz = 0, weight = 0;
      for (let k = i; k < i+3; k++) {
        const p = indices[k];
        nz += vertices[p*13+5];
        for (let j = 0; j < 4; j++) {
          if (joints[p*26+14+j] === bone) weight += vertices[p*13+9+j];
        }
      }
      return nz/3 < -0.2 && weight/3 > 0.5;
    },
  });
  const patches = [32, 35, 39, 47, 43].map(contact);
  const labels = ['palm', 'index', 'middle', 'ring', 'little'];
  const wrist = mesh('body', { select: x => x > 65 && x < 76 });
  for (let f = 80; f < 120; f++) {
    const pose = m.subarray(f*134*12);
    wrist.skin(pose);
    for (const [i, patch] of patches.entries()) {
      patch.skin(pose);
      assert.ok(touches(patch, wrist, 0.4), `frame ${f} ${labels[i]} lost the wrist`);
    }
    // Check orientation separately. The wrist centres come closer
    // together as the palm closes, so their spacing cannot measure grip.
    const point = (i, x) => x*pose[i] - 39.24*pose[i+1] + 142.54689*pose[i+2] + pose[i+3];
    let depth = 0;
    for (const row of [0, 4, 8]) {
      const right = 32*12 + row;
      depth -= (point(8*12+row, 70.64873) - point(right, -70.64872)) * pose[right+2];
    }
    assert.ok(depth > 0, `frame ${f} caught the wrist with the back of the hand`);
  }
});

test('Double Ankle Sweep keeps the full left cuff and the wrist inside it clear of the rising knee', () => {
  const slug = 'double-ankle-sweep';
  const m = sequence('take-' + slug);
  const pressure = sleeveContacts(table('Sleeve'), slug);
  const volume = wristContacts(table('Wrist'), slug);
  const pants = mesh('pants');
  // The lining reaches x = 65.6 cm. Include the skin behind the opening
  // where the knee used to graze the wrist during the post.
  const wrist = mesh('body', { select: x => x > 62 });
  const sleeve = mesh('jacket', { drape: true, select: (x, y, z) => x > 43 && z > 120 });
  for (let row = 0; row < m.length; row += 134*12) {
    const f = row / (134*12), pose = m.subarray(row);
    for (const part of [pants, wrist, sleeve]) part.skin(pose, pressure[f]?.[0], volume[f]?.[0]);
    assert.ok(!crosses(wrist, pants), `frame ${f} left wrist crossed pants`);
    assert.ok(!crosses(sleeve, pants), `frame ${f} left sleeve crossed pants`);
  }
});

test('Rear Takedown uncurls both hooks without folding the fingers through the palm', () => {
  const m = sequence('take-rear-takedown');
  for (const side of [1, -1]) {
    const digits = mesh('body', { select: x => x*side > 83.2 });
    const palm = mesh('body', { select: (x, y, z) => x*side > 70 && x*side < 80.8 && z > 138.5 });
    for (let f = 75; f <= 82; f++) {
      const pose = m.subarray(f*134*12);
      digits.skin(pose);
      palm.skin(pose);
      assert.ok(!crosses(digits, palm), `frame ${f} ${side > 0 ? 'left' : 'right'} fingers crossed palm`);
    }
  }
});

test('both palms clear their own cuffs and hands clear the pants and jacket throughout each take', () => {
  const wrists = table('Wrist'), sleeves = table('Sleeve');
  const pants = mesh('pants');
  const jacket = select => mesh('jacket', { drape: true, select });
  const trunk = jacket((x, y, z) => Math.abs(x) <= 22 || z <= 120);
  // The forearm normally passes through the sleeve opening. Test just
  // the palm side of the wrist ring against the wearer's own cuff.
  const sides = [1, -1].map(sign => ({
    hand: mesh('body', { select: x => sign*x > 65.75 }),
    palm: mesh('body', { select: x => sign*x > 69.7 }),
    cuff: jacket((x, y, z) => sign*x >= 43 && z > 120),
  }));
  for (const key of takes) {
    const m = sequence(key), slug = key.slice(5);
    const pressure = sleeveContacts(sleeves, slug), volume = wristContacts(wrists, slug);
    for (let row = 0; row < m.length; row += 134*12) {
      const f = row / (134*12);
      for (const actor of [0, 1]) {
        const pose = m.subarray(row + actor*65*12);
        const skin = part => part.skin(pose, pressure[f]?.[actor], volume[f]?.[actor]);
        skin(pants);
        skin(trunk);
        for (const [side, { hand, palm, cuff }] of sides.entries()) {
          const label = `${slug} frame ${f} actor ${actor} ${side ? 'right' : 'left'}`;
          skin(hand);
          skin(palm);
          skin(cuff);
          assert.ok(!crosses(hand, pants), label + ' hand crossed pants');
          assert.ok(!crosses(hand, trunk), label + ' hand crossed jacket');
          assert.ok(!crosses(palm, cuff), label + ' palm crossed cuff');
        }
        assert.ok(!crosses(sides[0].hand, sides[1].hand), `${slug} frame ${f} actor ${actor} hands crossed`);
      }
    }
  }
});
