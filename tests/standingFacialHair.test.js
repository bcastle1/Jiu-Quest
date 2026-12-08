import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { FACIAL_HAIR_STYLES } from '../src/unreal/facialHair.js';
import { needsStandingFacialHair, standingFacialHair } from '../src/unreal/standingFacialHair.js';

test('native Standard and Dean hairstyles keep their registered clean-shaven or stubble render', () => {
  for (const athleteFace of ['original', 'dean']) {
    for (const style of ['none', 'stubble']) {
      assert.equal(needsStandingFacialHair({ athleteFace, athleteBeard: style, athleteFacialHair: style }), false);
    }
    assert.equal(needsStandingFacialHair({ athleteFace, athleteFacialHair: 'moustache' }), true);
  }
  assert.equal(needsStandingFacialHair({ athleteFace: 'aoi', athleteFacialHair: 'none' }), true);
  assert.equal(needsStandingFacialHair({ athleteFace: 'aoi' }), false);
});

test('standing beard plates use the chosen face, camera, and role', () => {
  for (const { id: athleteFace } of ATHLETE_FACES) {
    for (const { id: style } of FACIAL_HAIR_STYLES) {
      const fighter = { athleteFace, athleteFacialHair: style };
      let count = 0;
      for (const camera of ['side', 'front']) for (const role of ['lead', 'other']) {
        const patch = standingFacialHair(fighter, camera, role);
        if (hasFeminineBody(athleteFace)) {
          assert.equal(patch, null);
          continue;
        }
        if (!patch) continue; // A clean-shaven face or fully occluded style needs no delta.
        count++;
        for (const part of [patch, patch.erase].filter(Boolean)) {
          const [x, y, w, h] = part.box;
          assert.ok(w > 0 && h > 0 && x >= 0 && y >= 0 && x+w <= 1620 && y+h <= 1080);
          assert.ok(existsSync(new URL('../public'+part.url, import.meta.url)), part.url);
        }
      }
      if (!hasFeminineBody(athleteFace) && style !== 'none') assert.ok(count >= 3, `${athleteFace} ${style}`);
    }
  }
});
