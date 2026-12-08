import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { createFighter } from '../src/storage.js';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { selectedAthleteSkinTone, skinToneTransform, tintSkinPixels } from '../src/unreal/athleteSkin.js';
import { FACIAL_HAIR_STYLES, classicFacialHair, selectedFacialHair } from '../src/unreal/facialHair.js';
import { frontFacialHair } from '../src/unreal/frontFacialHair.js';
import { getArenaAppearanceKey } from '../src/arena/appearance.js';

test('older fighters retain authored skin and facial hair, and an explicit tone keeps photographic detail', () => {
  const old = createFighter({ skinTone: '#6f432f', athleteBeard: 'stubble' });
  assert.equal(selectedAthleteSkinTone(old), null);
  assert.equal(selectedFacialHair(old), null);
  assert.equal(old.athleteBeard, 'stubble');
  const invalid = createFighter({ athleteSkinTone: 'wrong', athleteFacialHair: 'missing' });
  assert.equal(invalid.athleteSkinTone, null);
  assert.equal(invalid.athleteFacialHair, null);
  const lighter = skinToneTransform(createFighter({ athleteSkinTone: '#F1C6A8' }));
  const darker = skinToneTransform(createFighter({ athleteSkinTone: '#6f432f' }));
  for (const transform of [lighter, darker]) for (const curve of transform) {
    assert.ok(curve.every((v, i) => i === 0 || v >= curve[i - 1]));
    assert.deepEqual([curve[0], curve[255]], [0, 255]);
  }
  const source = new Uint8ClampedArray([148, 103, 79, 255, 10, 10, 10, 255, 190, 190, 190, 255, 148, 103, 79, 0]);
  const light = tintSkinPixels(source.slice(), lighter), dark = tintSkinPixels(source.slice(), darker);
  assert.ok(light[0] > source[0] && source[0] > dark[0]);
  assert.deepEqual(light.slice(4), source.slice(4));
  assert.deepEqual(dark.slice(4), source.slice(4));
});

test('male styles have registered artwork and female athletes ignore saved facial hair', () => {
  for (const face of ATHLETE_FACES) for (const { id } of FACIAL_HAIR_STYLES) {
    const fighter = createFighter({ athleteFace: face.id, athleteFacialHair: id });
    const patch = frontFacialHair(fighter, { includeNative: true });
    if (hasFeminineBody(face.id)) {
      assert.equal(selectedFacialHair(fighter), null);
      assert.equal(patch, null);
    } else {
      assert.equal(selectedFacialHair(fighter), id);
      assert.ok(patch && existsSync(new URL('../public' + patch.url, import.meta.url)), face.id + ' ' + id);
    }
  }
  const fighter = { look: 'classic', gender: 'boy', classicFacialHair: 'goatee' };
  assert.equal(classicFacialHair(fighter), 'goatee');
  assert.equal(classicFacialHair({ ...fighter, gender: 'girl' }), null);
  assert.notEqual(getArenaAppearanceKey('standing', fighter), getArenaAppearanceKey('standing', { ...fighter, classicFacialHair: 'none' }));
});
