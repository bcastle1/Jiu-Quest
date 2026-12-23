import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { customizationOptions } from '../src/storage.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { studyLook } from '../src/unreal/studyCast.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import native from '../src/unreal/animationSkinColors.json' with { type: 'json' };
import { pairedStudies } from '../src/data/rotoEdge.js';

const tones = ['#eaba97', '#d99b71', '#b27c58', '#916346', '#724a32', '#563624'];
const swatches = customizationOptions.skinTones;
const rgb = hex => [...Buffer.from(hex.slice(1), 'hex')];

test('all fitted techniques keep the selected complexion with the fighter in either role', () => {
  const slugs = pairedStudies.map(study => study.slug);
  const packed = Object.keys(assets).filter(id => id.startsWith('take-'));
  assert.deepEqual(slugs.map(slug => 'take-' + slug).sort(), packed.sort(), 'each packed motion has exactly one study');
  assert.equal(swatches.length, tones.length);
  for (const slug of slugs) for (const side of ['fighter', 'opponent']) {
    const [clip] = gameplayClipViews(unrealClipMoveId(slug), side);
    assert.equal(clip.appearance().recolor, false);
    for (const [i, chip] of swatches.entries()) {
      const j = swatches.length - i - 1;
      const classic = { look: 'classic', skinTone: chip.toUpperCase(), athleteSkinTone: swatches[j] };
      const custom = { look: 'unreal', athleteFace: 'omari', athleteSkinTone: swatches[j], skinTone: chip };
      const cast = clip.appearance(classic, custom);
      assert.equal(cast.recolor, true);
      assert.deepEqual([cast.fighter.skin, cast.opponent.skin], [tones[i], tones[j]], slug);
      assert.deepEqual(cast.pair.map(s => '#' + s.split('.')[6]), [tones[i], tones[j]]);
      assert.equal(studyLook({ skinTone: chip }).split('.')[6], tones[i].slice(1));
      assert.equal(clip.appearance({ ...custom, athleteSkinTone: null }).fighter.skin, native.omari);
    }
    const track = clip.skinTrack;
    assert.ok(track, slug);
    const mask = readFileSync(new URL('../public/assets/clip-face-tracks/skin-' + track.name + '.png', import.meta.url));
    assert.equal(track.name, 'study-' + slug + '-' + side);
    assert.equal(mask.readUInt32BE(16), 8 * clip.width / 4);
    assert.equal(mask.readUInt32BE(20), Math.ceil(clip.frames / 8) * clip.height / 4);
  }
});

// Read the same packed vertices as the two animation players. The joint
// palette moves them each frame, but RGB and tint membership stay fixed.
function readSkin(id) {
  const data = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets[id], import.meta.url)));
  const skin = [];
  for (let i = 0; i < data.readUInt32LE(0); i++) {
    const p = 8 + i * 52, joint = data.readUInt16LE(p + 28);
    const eye = joint === 65 || joint === 66;
    assert.equal(data[p + 27], eye ? 254 : 255, id + ' tint mask');
    if (!eye) skin.push({
      joint, x: data.readFloatLE(p), y: data.readFloatLE(p + 4), z: data.readFloatLE(p + 8),
      color: data.subarray(p + 24, p + 27),
    });
  }
  return skin;
}

function median(vertices) {
  assert.ok(vertices.length > 25);
  return [0, 1, 2].map(k => {
    const values = vertices.map(v => v.color[k]).sort((a, b) => a - b);
    assert.ok(values.at(-1) - values[0] >= 4, 'keep local texture');
    return values[Math.floor(values.length / 2)];
  });
}

test('both hands and feet retain the cheek midtone for every face and swatch', () => {
  const body = readSkin('body');
  const limbs = [[8, 28], [32, 52], [57, 58], [62, 63]].map(([first, last]) =>
    median(body.filter(v => v.joint >= first && v.joint <= last)));
  for (const [face, base] of Object.entries(native)) {
    // Project the rest pose into head space (cm) and sample below the eyes.
    const cheek = median(readSkin('face-' + face).filter(({ x, y, z }) => {
      const up = .99958 * (z - 156.977) + .028966 * (y + 34.44);
      const forward = .99958 * (y + 34.44) - .028966 * (z - 156.977);
      return forward > 7.8 && Math.abs(x) > 2.1 && up > .3 && up < 2.9;
    }));
    const reference = rgb(base);
    for (const target of [base, ...tones]) for (const limb of limbs) {
      rgb(target).forEach((value, k) => {
        const delta = value * (cheek[k] / reference[k] - limb[k] / 160);
        assert.ok(Math.abs(delta) < 9, face + ' ' + target + ' channel ' + k + ' mismatch ' + delta);
      });
    }
  }
});
