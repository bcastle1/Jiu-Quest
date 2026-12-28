import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import { ATHLETE_HEADS, athleteHeadPicture } from '../src/unreal/athleteHeads.js';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { frontGiField, hasFeminineBody } from '../src/unreal/athleteBody.js';
import { shavedCrownFace, shavedThumbnailField } from '../src/unreal/shavedCrown.js';
import scalps from '../src/unreal/athleteScalps.json' with { type: 'json' };

const sharp = loadSharp();
const picture = (face, hair) => athleteHeadPicture({ athleteFace: face, athleteHair: hair, athleteHairStyled: true });
const raster = url => sharp(Buffer.from(decodeURIComponent(url.split(',')[1]))).removeAlpha().raw().toBuffer();
const file = url => fileURLToPath(new URL('../public' + url, import.meta.url));

test('only visible shaved cuts need a fit, even when another style uses the same scalp', () => {
  assert.equal(shavedCrownFace(null), null);
  const natural = ['omari', 'original', 'orlando', 'jelena'];
  for (const { id } of ATHLETE_FACES) {
    const expected = natural.includes(id) ? null : id;
    assert.equal(shavedCrownFace(picture(id, 'shaved').key), expected);
    assert.equal(shavedCrownFace(picture(id, 'short-casual').key), null);
    assert.equal(shavedCrownFace(athleteHeadPicture({ athleteFace: id }).key), null);
  }
  assert.equal(shavedCrownFace('dean/shaved/brown/stubble'), 'dean');
  assert.equal(picture('victor', 'short-casual').base, picture('victor', 'shaved').base);
});

// Sample each actual front render at the edge of the lit skin, once with the
// browser's displacement and once without. Each row is a fraction of skull width.
async function measure(face) {
  const { cx, top, width } = scalps[face];
  const plate = picture(face, 'shaved');
  const crown = shavedCrownFace(plate.key);
  const [left, y] = ATHLETE_HEADS.athlete.headBox;
  const patches = plate.head ? [{ input: file(plate.head.url), left, top: y }] : [];
  const raw = await sharp(file(plate.base)).composite(patches).ensureAlpha().raw().toBuffer();
  const field = await raster(frontGiField(hasFeminineBody(face), false, crown));
  const thumb = crown && await raster(shavedThumbnailField(crown));
  return [.05, .10, .15, .20, .25, .30, .35].map(depth => {
    const row = Math.floor(top + width * depth);
    function span(fitted) {
      function light(x) {
        const pixel = row * 900 + x;
        const red = field[pixel * 3];
        if (thumb) assert.ok(Math.abs(thumb[(row * 324 + x - 267) * 3] - red) <= 1, face + ' picker registration');
        const offset = fitted ? Math.round((red / 255 - .5) * 72) : 0;
        return raw[(pixel + offset) * 4];
      }
      let l = Math.floor(cx), r = l;
      while (l > 310 && light(l) > light(l + 6) * .45 + 3) l--;
      while (r < 550 && light(r) > light(r - 6) * .45 + 3) r++;
      return r - l - 1;
    }
    const before = span(false), after = span(true);
    return { width: after / width, reduction: before - after };
  });
}

test('fitted crowns match Omari without shrinking the entire head or moving the brows', async () => {
  const reference = await measure('omari');
  for (const { id } of ATHLETE_FACES) {
    if (!shavedCrownFace(picture(id, 'shaved').key)) continue;
    const rows = await measure(id);
    rows.forEach(({ width, reduction }, i) => {
      assert.ok(Math.abs(width - reference[i].width) < .025, id + ' outline at row ' + i);
      if (id === 'victor' && i <= 2) assert.ok(reduction >= 8 && reduction <= 10);
    });
    const map = await raster(frontGiField(hasFeminineBody(id), true, id));
    const { top, width } = scalps[id];
    for (let y = Math.ceil(top + .4 * width); y < 230; y++) {
      for (let x = 345; x < 515; x += 5) assert.equal(map[(900 * y + x) * 3], 128, id + ' facial features');
    }
  }
});
