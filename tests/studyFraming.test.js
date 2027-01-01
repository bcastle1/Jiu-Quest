import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { sleeveContacts } from '../src/unreal/sleeveBend.js';
import { readStudy, studyFrame } from '../src/unreal/studyHandoff.js';
import { wristContacts } from '../src/unreal/wristVolume.js';
import { load, mesh } from './helpers/studySurface.js';

const contacts = name => readFileSync(new URL(
  '../unreal/ArmbarWeb/Source/ArmbarWeb/' + name + 'Contacts.inl', import.meta.url), 'utf8');
const sleeves = contacts('Sleeve'), wrists = contacts('Wrist');

// The 16:9 film and inline player both push in 8% from the recorded camera.
// Check perspective at each posed vertex. A joint box misses the toes in
// Triangle Choke and a bare head misses the high bun during the arm lock.
test('both athletes fit inside the Training camera throughout every lesson', () => {
  checkCamera(pairedStudies.map(({ slug }) => slug), .02);
});

test('Arena strikes and both knockdowns leave room for raised hair and feet', () => {
  checkCamera(['right-rib-punch', 'front-kick', 'right-rib-knockdown', 'front-kick-knockdown'], .015);
});

function checkCamera(slugs, edgeMargin) {
  const parts = ['body', 'pants', 'jacket', 'belt', 'hair-updo-buns', 'hair-braided-updo', 'hair-straight-bangs']
    .map(name => mesh(name, { drape: true }));
  const tan = Math.tan(18.5 * Math.PI / 180);
  for (const slug of slugs) {
    const bytes = load('take-' + slug);
    const take = readStudy(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      sleeveContacts(sleeves, slug), wristContacts(wrists, slug));
    for (let f = 0; f < take.count; f++) {
      const { pose, pressure, volume, camera } = studyFrame(take, f);
      const [x, y, z, radius, yaw, pitch] = camera;
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      for (const role of [0, 1]) {
        const bones = pose.subarray(role * 65 * 12);
        for (const part of parts) {
          part.skin(bones, pressure?.[role], volume?.[role]);
          const p = part.points;
          for (let i = 0; i < p.length; i += 3) {
            const dx = p[i] - x, dy = p[i+1] - y, dz = p[i+2] - z;
            const forward = dx * cy + dy * sy;
            const halfHeight = .92 * radius - tan * (forward * cp + dz * sp);
            const extent = Math.max(Math.abs(dz * cp - forward * sp), Math.abs(dx * sy - dy * cy) * 9/16);
            if (!(extent < (1 - 2 * edgeMargin) * halfHeight)) {
              assert.fail(`${slug} frame ${f}, role ${role}, ${part.name} too close to the edge`);
            }
          }
        }
      }
    }
  }
}
