import assert from 'node:assert/strict';
import test from 'node:test';
import { ATHLETE_FACES, athleteHairsForFace, ATHLETE_HAIR_COLORS } from '../src/unreal/athleteHeadOptions.js';
import { studioLook } from '../src/unreal/profileTake.js';
import { studyPair, studyProfiles } from '../src/unreal/studyCast.js';
import { viewerFragment, viewerProfiles } from '../src/unreal/viewerProfiles.js';

function checkLink(first, second) {
  const pair = studyPair(first, second);
  const profiles = studyProfiles(first, second);
  const hash = viewerFragment(pair, profiles);
  assert.equal(new URLSearchParams(hash.slice(1)).get('cast'), pair.join('~'));
  assert.doesNotMatch(hash, /private|https:|\s|%|[\[\]{}]/);
  const decoded = viewerProfiles(pair, hash);
  for (const side of [0, 1]) {
    assert.deepEqual(studioLook(decoded[side]), studioLook(profiles[side]), hash);
  }
  return hash;
}

test('the Full 3D fragment preserves camera layers for every face, cut and dye', () => {
  for (const { id } of ATHLETE_FACES) {
    const preset = { look: 'unreal', athleteFace: id, name: 'Private', id: 'private', progress: { private: 1 } };
    for (const { id: hair } of athleteHairsForFace(id)) {
      for (const { id: color } of ATHLETE_HAIR_COLORS) {
        checkLink(preset, { ...preset, athleteHairStyled: true, athleteHair: hair, athleteHairColor: color,
          athleteFacialHair: 'short-beard', athleteSkinTone: '#a86b4d' });
      }
    }
  }
});

test('the same wardrobe can carry a native beard or explicit shave, with independent complexions', () => {
  const native = { look: 'unreal', athleteFace: 'isaiah', giTop: '#151922', giPants: '#151922', emblem: 'lion' };
  const clean = { ...native, athleteFacialHair: 'none' };
  const pair = studyPair(native, clean);
  assert.equal(pair[0], pair[1]);
  assert.notEqual(checkLink(native, clean), checkLink(clean, native));
  checkLink({ look: 'classic', gender: 'girl', hairStyle: 'bald' },
    { ...native, athleteHairStyled: true, athleteHair: '360-waves', athleteHairColor: 'groom', athleteSkinTone: '#231e22' });
  checkLink({ look: 'unreal', athleteFace: 'dean', athleteBeard: 'stubble' }, { ...native, athleteFacialHair: 'moustache' });
});

test('old links, direct visits and bad profile fields cannot introduce asset paths', () => {
  const pair = studyPair({ look: 'unreal', athleteFace: 'omari', athleteHairStyled: true,
    athleteHair: 'shaved', athleteSkinTone: '#120805', athleteFacialHair: 'goatee' });
  const [old] = viewerProfiles(pair, '#cast=' + pair.join('~'));
  assert.equal(studioLook(old).skin, '#120805');
  assert.equal(studioLook(old).beard, 'goatee');
  assert.equal(studioLook(old).hair, 'shaved');
  assert.deepEqual(viewerProfiles(null, '').map(p => p.athleteFace), ['original', 'tuya']);
  const [bad] = viewerProfiles(pair, '#heads=//private.//private.//private.//private~bad');
  assert.doesNotMatch(JSON.stringify(studioLook(bad)), /private/);
  assert.equal(viewerProfiles(['unknown.x.y.z'], '')[0], null);
});
