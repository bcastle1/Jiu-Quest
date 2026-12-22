import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';

// Classic used to treat an old lion emblem as skin. On dark pants that
// pattern remained visible even with the selectable patch turned off.
const lowerLeg = {
  profile: [130, 1595, 248, 1730],
  boxing: [135, 1276, 258, 1413],
  karate: [130, 1133, 237, 1244],
  'muay-thai': [143, 1415, 263, 1553],
  sambo: [164, 1026, 277, 1141],
  wrestling: [124, 1128, 234, 1252],
};

test('Classic pants tint covers the entire former emblem in every stance and portrait', async () => {
  const sharp = loadSharp();
  for (const [pose, [left, top, right, bottom]] of Object.entries(lowerLeg)) {
    const styles = pose === 'profile' ? ['', '-bald', '-crew-cut', '-long-hair', '-mohawk', '-slicked-back'] : [''];
    for (const style of styles) {
      const id = pose + style;
      const alpha = part => {
        const file = new URL(`../public/assets/characters/masks/v2/${id}-${part}.png`, import.meta.url);
        return sharp(fileURLToPath(file)).extract({ left, top, width: right-left, height: bottom-top })
          .extractChannel('alpha').raw().toBuffer();
      };
      const [pants, skin, body] = await Promise.all([
        alpha('pants'), alpha('skin'), alpha(pose === 'profile' ? 'body-no-belt' : 'body-no-hair-no-belt'),
      ]);
      assert.ok(body.includes(255) && pants.equals(body), id + ' must tint the whole shin');
      assert.ok(skin.every(value => value === 0), id + ' must keep the skin tone off the shin');
    }
  }
});
