import assert from 'node:assert/strict';
import test from 'node:test';
import atlas from '../public/assets/arena/hair/atlas-layout.json' with { type: 'json' };
import { ARENA_APPEARANCE_LAYOUT, getArenaAppearanceKey } from '../src/arena/appearance.js';
import { positionHair } from '../src/arena/positionHair.js';
import { illustratedStandIn } from '../src/unreal/athleteStandIn.js';

test('every illustrated head has a continuous ear anchor for every cut and retains its orientation', () => {
  for (const [key, layout] of Object.entries(ARENA_APPEARANCE_LAYOUT)) {
    layout.heads.forEach((target, role) => {
      assert.equal(positionHair(key, role, target, 'bald'), null);
      for (const [name, { crop }] of Object.entries(atlas.hair.styles)) {
        const fit = positionHair(key, role, target, name, crop);
        if (target.frontFacing) { assert.equal(fit, null); continue; }
        assert.ok(fit.split > 0 && fit.split < crop[2]);
        assert.ok(fit.pivotY > fit.rise && fit.pivotY < fit.rise + fit.h);
        assert.ok([fit.rearWidth, fit.frontWidth, fit.h].every(n => Number.isInteger(n) && n > 0));
        const dx = target.eye[0] - target.ear[0], dy = target.eye[1] - target.ear[1];
        assert.ok(fit.facing * (dx * Math.cos(fit.angle) + dy * Math.sin(fit.angle)) > 0);
      }
    });
  }
});

test('position art follows the face preset, an explicit shaved head, and the selected patch', () => {
  const saved = { look: 'unreal', athleteFace: 'tuya', hairStyle: 'shadow spikes', emblem: 'wave' };
  const preset = illustratedStandIn(saved);
  assert.equal(preset.hairStyle, 'curly guard');
  assert.equal(preset.emblem, 'wave');
  const shaved = illustratedStandIn({ ...saved, athleteHair: 'shaved', athleteHairStyled: true });
  assert.equal(shaved.hairStyle, 'bald');
  assert.notEqual(getArenaAppearanceKey('guard', preset), getArenaAppearanceKey('guard', shaved));
  assert.equal(saved.hairStyle, 'shadow spikes');
});
