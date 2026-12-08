import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { FACIAL_HAIR_STYLES } from '../src/unreal/facialHair.js';
import { frontFacialHair } from '../src/unreal/frontFacialHair.js';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';

const image = url => readFileSync(new URL(`../public${url}`, import.meta.url));
const maleFaces = ATHLETE_FACES.filter(face => !hasFeminineBody(face.id));

test('each male Unreal face has a registered jaw plate for every selected style', async () => {
  const sharp = loadSharp();
  for (const { id } of maleFaces) {
    const fighter = { look: 'unreal', athleteFace: id };
    assert.equal(frontFacialHair(fighter), null, 'the authored appearance stays the default');
    for (const { id: style } of FACIAL_HAIR_STYLES) {
      const selection = { ...fighter, athleteFacialHair: style };
      const projected = frontFacialHair(selection, { includeNative: true });
      const [x, y, width, height] = projected.box;
      const { leftEye, rightEye, nose, lipUpper, lipLower, chin } = projected.landmarks;
      assert.ok(rightEye[0] < nose[0] && nose[0] < leftEye[0]);
      assert.ok(y < nose[1] && nose[1] < lipUpper[1] && lipUpper[1] < lipLower[1] && lipLower[1] < chin[1]);
      assert.ok(chin[0] > x && chin[0] < x + width && chin[1] < y + height);
      const front = frontFacialHair(selection);
      const styled = frontFacialHair({ ...selection, athleteHairStyled: true, athleteHair: 'shaved', athleteHairColor: 'black' });
      if (['original', 'dean'].includes(id) && ['none', 'stubble'].includes(style)) {
        assert.equal(front, null, 'the existing front render already carries the native shave or stubble');
      } else {
        assert.ok(front);
        assert.equal(styled.url, projected.url);
      }
      const skin = await sharp(image(projected.skinUrl)).metadata();
      assert.deepEqual([skin.format, skin.width, skin.height, skin.hasAlpha], ['png', width, height, false]);
      const urls = new Set([projected.url, projected.eraseUrl, front?.url].filter(Boolean));
      for (const url of urls) {
        const meta = await sharp(image(url)).metadata();
        assert.deepEqual([meta.format, meta.width, meta.height, meta.hasAlpha], ['png', width, height, true], url);
      }
    }
  }
  for (const { id } of ATHLETE_FACES.filter(face => hasFeminineBody(face.id))) {
    assert.equal(frontFacialHair({ athleteFace: id, athleteFacialHair: 'moustache' }), null);
  }
});

test('the four separate groom overlays place the moustache above the goatee and beard', async () => {
  const sharp = loadSharp();
  const plate = frontFacialHair({ athleteFace: 'original', athleteFacialHair: 'moustache' });
  const [, top, width, height] = plate.box;
  const lowerLip = Math.round(plate.landmarks.lipLower[1] - top);
  for (const { id } of FACIAL_HAIR_STYLES.filter(style => style.id !== 'none')) {
    const url = `/assets/unreal-athlete/facial-hair/groom/${id}.webp`;
    const { data, info } = await sharp(image(url)).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [width, height]);
    const opacity = (start, end) => data.subarray(start * width, end * width).reduce((a, b) => a + b, 0) / 255;
    assert.ok(opacity(lowerLip - 26, lowerLip + 2) > 30, id);
    const jaw = opacity(lowerLip + 12, height);
    if (id === 'moustache') assert.ok(jaw < 1, 'moustache leaves the chin clear');
    else assert.ok(jaw > 50, id);
  }
});
