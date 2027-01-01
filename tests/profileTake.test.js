import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesProfileTake } from '../src/unreal/profileTake.js';

const fighter = {
  look: 'unreal', athleteFace: 'cameron', athleteHairStyled: true,
  athleteHair: '360-waves', athleteHairColor: 'brown', athleteFacialHair: 'stubble',
  athleteSkinTone: '#d99b71', giTop: '#151922', giPants: '#151922', emblem: 'phoenix',
};
const rank = { belt: 'white', stripes: 2 };

test('the fixed Unreal wardrobe only appears for its exact character and displayed rank', () => {
  assert.ok(matchesProfileTake(fighter, rank));
  for (const [key, value] of Object.entries({
    look: 'classic', athleteFace: 'isaiah', athleteHair: 'shaved', athleteHairColor: 'black',
    athleteFacialHair: 'none', athleteSkinTone: '#f2cdb2', giTop: '#b61f2b', giPants: '#112a58',
    emblem: 'lion',
  })) assert.equal(matchesProfileTake({ ...fighter, [key]: value }, rank), false, key);
  assert.equal(matchesProfileTake(fighter, { ...rank, belt: 'blue' }), false);
  assert.equal(matchesProfileTake(fighter, { ...rank, stripes: 3 }), false);
  assert.equal(matchesProfileTake(fighter, undefined), false);
});

test('all studio camera positions have complete WebP files', () => {
  for (const pitch of [-8, 0, 10, 20, 30]) {
    for (let yaw = 0; yaw < 360; yaw += pitch ? 15 : 5) {
      const name = pitch + '-' + String(yaw).padStart(3, '0') + '.webp';
      const file = readFileSync(new URL('../public/assets/profile-orbit/cameron/' + name, import.meta.url));
      assert.equal(file.toString('ascii', 8, 12), 'WEBP', name);
      assert.equal(file.readUInt32LE(4) + 8, file.length, name);
    }
  }
});
