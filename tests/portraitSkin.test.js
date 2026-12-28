import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import { savedAthleteAppearance, palette } from '../src/athleteAppearance.js';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { ATHLETE_HEADS, athleteHeadPicture } from '../src/unreal/athleteHeads.js';
import { skinTones, renderedAthleteSkinTone } from '../src/unreal/athleteSkin.js';
import { portraitSkin, tintFacePixel, tintPortraitSkin } from '../src/unreal/portraitSkin.js';
import { illustratedStandIn } from '../src/unreal/athleteStandIn.js';

const file = url => fileURLToPath(new URL('../public' + url, import.meta.url));
const rgb = hex => [...Buffer.from(hex.slice(1), 'hex')];

test('existing saves keep the same swatch IDs and Original keeps the native render', () => {
  assert.deepEqual(palette.skin, ['#f1c6a8', '#d99b71', '#a86b4d', '#6f432f', '#3d241b', '#120805']);
  for (const id of palette.skin) {
    const fighter = savedAthleteAppearance({ look: 'unreal', athleteFace: 'omari', athleteSkinTone: id.toUpperCase() });
    assert.equal(fighter.athleteSkinTone, id);
    assert.equal(illustratedStandIn(fighter).skinTone, renderedAthleteSkinTone(fighter));
    assert.equal(renderedAthleteSkinTone(fighter), skinTones[id].pigment);
  }
  for (const value of [null, undefined, 'invalid']) assert.equal(portraitSkin({ athleteSkinTone: value }), null);
  assert.equal(portraitSkin({ look: 'classic', athleteSkinTone: palette.skin[0] }), null);
});

function median(values) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

// Sample the actual two cheeks and wrist, independently of the calibration
// region. Both directions of transfer must work on every available face.
test('six ordered tones retain cheek detail and match both light and dark wrists across the roster', async () => {
  const sharp = loadSharp();
  const { width, headBox: [left, top] } = ATHLETE_HEADS.athlete;
  for (const { id } of ATHLETE_FACES) {
    const fighter = { athleteFace: id, athleteHairStyled: true, athleteHair: 'shaved' };
    const picture = athleteHeadPicture(fighter);
    const patches = picture.head ? [{ input: file(picture.head.url), left, top }] : [];
    const raw = await sharp(file(picture.base)).composite(patches).ensureAlpha().raw().toBuffer();
    const mask = await sharp(file('/assets/unreal-athlete/front-skin/' + id + '-shaved.webp')).greyscale().raw().toBuffer();
    const pixel = (x, y) => (y * width + x) * 4;
    let last = 256;
    for (const key of palette.skin) {
      const chosen = { ...fighter, athleteSkinTone: key };
      const transform = portraitSkin(chosen);
      const face = new Uint8ClampedArray(400 * 400 * 4);
      const cheeks = [[], [], []], wrist = [[], [], []];
      for (const start of [382, 452]) for (let y = 160; y < 176; y++) for (let x = start; x < start + 22; x++) {
        const index = y * 400 + x - 230;
        if (mask[index] < 200) continue;
        face.set(raw.subarray(pixel(x,y), pixel(x,y) + 4), 4 * index);
        tintFacePixel(face, index * 4, transform, mask[index] / 255);
        cheeks.forEach((values, channel) => values.push(face[4 * index + channel]));
      }
      const body = portraitSkin(chosen, true);
      for (let y = 853; y < 872; y++) {
        const row = new Uint8ClampedArray(raw.subarray(pixel(694,y), pixel(713,y)));
        tintPortraitSkin(row, body);
        row.forEach((value, i) => { if (i % 4 !== 3) wrist[i % 4].push(value); });
      }
      const color = cheeks.map(median), hand = wrist.map(median);
      const label = id + ' ' + key + ' cheek ' + color + ' hand ' + hand;
      assert.ok(color[0] < last - 8, label);
      last = color[0];
      assert.ok(color[0] > color[1] && color[1] > color[2], label);
      assert.ok(cheeks[0].at(-1) - cheeks[0][0] > 7, label);
      rgb(skinTones[key].photo).forEach((target, c) => {
        assert.ok(Math.abs(hand[c] - target) <= 4, label);
        assert.ok(Math.abs(color[c] - target) < 21, label);
      });
    }
  }
});

test('transparent skin, grey cloth, masked eyes and black background stay untouched', () => {
  const data = new Uint8ClampedArray([122, 85, 67, 0, 180, 180, 180, 255, 0, 0, 0, 255, 89, 55, 46, 255]);
  const before = data.slice();
  const transform = portraitSkin({ athleteFace: 'omari', athleteSkinTone: palette.skin[0] });
  tintPortraitSkin(data.subarray(0, 12), transform);
  tintFacePixel(data, 12, transform, 0);
  assert.deepEqual(data, before);
});
