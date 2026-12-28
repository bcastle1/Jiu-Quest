import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { standingHeadCut } from '../src/unreal/standingAnimationAppearance.js';
import { registerStandingCrown, standingCutImage } from '../src/unreal/standingCrown.js';
import { portraitSkin, tintPortraitSkin } from '../src/unreal/portraitSkin.js';

const sharp = loadSharp();
const fighter = id => ({ look: 'unreal', athleteFace: id, athleteHair: 'shaved', athleteHairStyled: true });

test('the lightened scalp includes the neutral rim, leaving clear pixels and eye detail alone', () => {
  const actor = { ...fighter('omari'), athleteSkinTone: '#f1c6a8' };
  const data = new Uint8ClampedArray([62,62,62,255, 62,62,62,0, 62,62,62,255]);
  const before = data.slice();
  tintPortraitSkin(data, portraitSkin(actor), 2);
  assert.ok(data[0] > 165);
  assert.deepEqual(data.subarray(4), before.subarray(4));
  tintPortraitSkin(before, portraitSkin({ ...fighter('victor'), athleteSkinTone: '#120805' }), 2);
  assert.equal(before[0], 62);
});

test('a transferred groom, saved inactive choice and Omari all retain their original masks', async () => {
  const victor = fighter('victor');
  for (const actor of [fighter('omari'), { ...victor, athleteHair: 'brush-cut' },
    { ...victor, athleteHairStyled: false }, { ...victor, look: 'classic' }]) {
    await registerStandingCrown({}, 'side', 'lead', actor, {});
  }
});

// Pass the real matte as a white-on-black photograph too. Every antialiased
// pixel of the fitted photograph must line up with its new cutout alpha.
async function silhouette(id, camera, role) {
  const actor = fighter(id);
  const [{ url, box: [x,y,width] }] = standingHeadCut(camera, role, actor);
  const path = fileURLToPath(new URL('../public' + url, import.meta.url));
  const original = await sharp(path).ensureAlpha().raw().toBuffer();
  const image = { width, height: 48, data: new Uint8ClampedArray(original.subarray(0, 48 * width * 4)) };
  const photo = { data: image.data.map((_,i) => image.data[i - i%4 + 3]) };
  const studio = { getContext: () => ({
    getImageData: () => photo,
    putImageData: (_,left,top) => assert.deepEqual([left,top], [x,y]),
  }) };
  const matte = { getContext: () => ({
    canvas: image, drawImage() {}, getImageData: () => image, putImageData() {},
  }) };
  const loadImage = () => original;
  await registerStandingCrown(studio, camera, role, actor, { loadImage, makeCanvas: () => matte });
  assert.equal(standingCutImage({}, url, loadImage), original);
  const masked = standingCutImage(studio, url, loadImage);
  const label = [id,camera,role].join(' ');
  const rows = [];
  for (let row = 0; row < image.height; row++) {
    let span = 0, before = 0;
    for (let col = 0; col < width; col++) {
      const i = 4*(row*width + col);
      const alpha = masked === original ? original[i+3] : masked.data[i+3];
      assert.equal(alpha, photo.data[i], label);
      before += original[i+3] / 255;
      if (row >= 47) assert.equal(alpha, original[i+3], label);
      span += alpha / 255;
    }
    assert.ok(span <= before + .1, label);
    rows.push(span);
  }
  const top = Math.floor(original.findIndex((v,i) => i%4 === 3 && v >= 128) / (4*width));
  const span = rows[top + 45];
  return [.05,.10,.15,.20,.25,.30,.35].map(depth => {
    const y = top + depth * span, i = Math.floor(y);
    return (rows[i] + (rows[i+1] - rows[i])*(y-i)) / span;
  });
}

test('all standing rigs align the shaved photograph and cutout to their own camera', async () => {
  for (const camera of ['side','front']) for (const role of ['lead','other']) {
    const target = await silhouette('omari', camera, role);
    for (const { id } of ATHLETE_FACES) {
      if (['omari','original','orlando','jelena'].includes(id)) continue;
      const actual = await silhouette(id, camera, role);
      actual.forEach((span, i) => {
        const label = [camera,role,id,i,span,target[i]].join(' ');
        assert.ok(span - target[i] < .012, label);
        if (id === 'victor') assert.ok(Math.abs(span - target[i]) < .012, label);
      });
    }
  }
});
