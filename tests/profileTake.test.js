import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { palette } from '../src/athleteAppearance.js';
import { ATHLETE_FACES, ATHLETE_HAIR_COLORS, athleteHairsForFace, hasRenderedHair } from '../src/unreal/athleteHeadOptions.js';
import { FACIAL_HAIR_STYLES } from '../src/unreal/facialHair.js';
import tiles from '../src/unreal/profileTiles.json' with { type: 'json' };
import crops from '../src/unreal/profileCrops.json' with { type: 'json' };
import collars from '../src/unreal/profileCollars.json' with { type: 'json' };
import crowns from '../src/unreal/profileCrowns.json' with { type: 'json' };
import { jacketTile, grid, columns } from '../src/unreal/profileJacket.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import groomTones from '../src/unreal/profileGroomTones.json' with { type: 'json' };
import nativeTakes from '../src/unreal/profileNative.json' with { type: 'json' };
import { measurePortraitShine, matchPortraitShine } from '../src/unreal/profileHighlights.js';
import { shadeProfileHair } from '../src/unreal/profileHair.js';
import hairTones from '../src/unreal/profileHairTones.json' with { type: 'json' };
import { profileAsset } from '../src/unreal/profileMedia.js';
import { capturedCamera, sheetFor, studioLook, matchesProfileTake } from '../src/unreal/profileTake.js';

const fighter = {
  look: 'unreal', athleteFace: 'cameron', athleteHairStyled: true,
  athleteHair: '360-waves', athleteHairColor: 'brown', athleteFacialHair: 'stubble',
  athleteSkinTone: '#d99b71', giTop: '#151922', giPants: '#151922', emblem: 'phoenix',
};
const rank = { belt: 'white', stripes: 2 };

test('the fixed Unreal wardrobe only appears for its exact character and displayed rank', () => {
  assert.ok(matchesProfileTake(fighter, rank));
  for (const [key, value] of Object.entries({
    look: 'classic', athleteFace: 'isaiah', athleteHair: 'shaved', athleteHairColor: 'black',
    athleteFacialHair: 'none', athleteSkinTone: '#f2cdb2', giTop: '#b61f2b', giPants: '#112a58',
    emblem: 'lion',
  })) assert.equal(matchesProfileTake({ ...fighter, [key]: value }, rank), false, key);
  assert.equal(matchesProfileTake(fighter, { ...rank, belt: 'blue' }), false);
  assert.equal(matchesProfileTake(fighter, { ...rank, stripes: 3 }), false);
  assert.equal(matchesProfileTake(fighter, undefined), false);
});

test('all studio camera positions have complete WebP files', () => {
  for (const pitch of [-8, 0, 10, 20, 30]) {
    for (let yaw = 0; yaw < 360; yaw += pitch ? 15 : 5) {
      verifyWebP('cameron', pitch + '-' + String(yaw).padStart(3, '0'));
    }
  }
});

test('every orbit camera has a separate fitted jacket projection', () => {
  const atlas = readFileSync(new URL('../src/unreal/profileJacketFit.webp', import.meta.url));
  assert.equal(atlas.toString('ascii', 12, 16), 'VP8L');
  const size = atlas.readUInt32LE(21);
  const width = (size & 0x3fff) + 1, height = ((size >>> 14) & 0x3fff) + 1;
  assert.equal(width, 2 * columns * grid, 'separate projection and fold coordinates');
  const seen = new Set();
  for (const pitch of [-8, 0, 10, 20, 30]) {
    for (let angle = 0; angle < 360; angle += pitch ? 15 : 5) {
      const { x, y } = jacketTile(pitch, angle);
      assert.ok(x >= 0 && y >= 0 && x + grid <= width / 2 && y + grid <= height);
      seen.add(x + ',' + y);
    }
  }
  assert.equal(seen.size, 168);
});

test('each Profile face, hairstyle, beard and gi swatch has a registered studio view', () => {
  const sheets = new Set();
  const shots = new Set();
  const poses = new Map();
  for (const pitch of [-8, 0, 10, 20, 30]) {
    for (let yaw = 0; yaw < 360; yaw += pitch ? 15 : 5) {
      const key = pitch + '-' + String(yaw).padStart(3, '0');
      shots.add(key);
      const { name, column, row } = sheetFor(pitch, yaw);
      const cell = [name, column, row].join('/');
      assert.ok(!poses.has(cell) && column >= 0 && column < 4 && row >= 0 && row < 3);
      poses.set(cell, key);
      sheets.add(name);
      assert.deepEqual(capturedCamera(pitch * Math.PI / 180), { pitch, step: pitch ? 15 : 5 });
      const crop = crops[pitch];
      const bounds = collars[key];
      assert.equal(bounds.length, 72, key);
      for (let row = 0; row < bounds.length; row += 2) {
        const left = bounds[row], right = bounds[row + 1];
        assert.ok(0 <= left && left <= right && right <= 260, key);
      }
      assert.equal(tiles[key].length, 4);
      for (const n of [0, 2]) {
        const [x, y] = tiles[key].slice(n, n + 2);
        assert.ok((x === -1 && y === -1) || (x >= 0 && x + 128 <= crop.outWidth && y >= 128 && y + 128 <= crop.outHeight), key);
      }
    }
  }
  assert.equal(sheets.size, 14);
  assert.equal(shots.size, 168);
  assert.equal(Object.keys(tiles).length, shots.size);
  for (const name of shots) verifyWebP('cloth', name);
  const faces = new Set(), styles = new Set(), beards = new Set();
  for (const { id } of ATHLETE_FACES) {
    const preset = { look: 'unreal', athleteFace: id };
    const base = studioLook(preset, rank);
    assert.equal(base.id, id);
    assert.ok(base.nativeTake, id);
    assert.equal(studioLook({ ...preset, athleteHairStyled: true, athleteHair: 'shaved' }, rank).nativeTake, null);
    faces.add(base.face);
    if (!base.baseTake) styles.add(base.hair);
    assert.deepEqual(new Set(Object.keys(crowns[id])), shots);
    for (const [top, depth, ...edges] of Object.values(crowns[id])) {
      assert.ok(top > 0 && depth > 0 && edges.length === 10);
      for (let i = 0; i < edges.length; i += 2) {
        assert.ok(edges[i] >= 0 && edges[i] < edges[i + 1] && edges[i + 1] <= 260);
      }
    }
    assert.equal(studioLook({ ...preset, athleteFacialHair: 'none' }, rank).face, id);
    faces.add(id);
    for (const { id: cut } of athleteHairsForFace(id)) {
      for (const { id: color } of ATHLETE_HAIR_COLORS) {
        const styled = { ...preset, athleteHairStyled: true, athleteHair: cut, athleteHairColor: color };
        const selected = studioLook(styled, rank);
        const bound = (id === 'original' || id === 'dean') && hasRenderedHair(cut) && cut !== 'shaved';
        if (bound) {
          assert.ok(selected.baseTake);
          assert.equal(selected.baseTake, nativeTakes[[id, cut, color, 'none'].join('/')]);
        } else if (cut !== 'shaved') styles.add(selected.hair);
        for (const { id: style } of FACIAL_HAIR_STYLES) {
          const changed = studioLook({ ...styled, athleteFacialHair: style }, rank);
          assert.equal(changed.baseTake, selected.baseTake);
          assert.equal(changed.hair, selected.hair);
          if (hasFeminineBody(id) || style === 'none') assert.equal(changed.beard, 'none');
          else beards.add(id + '/' + changed.beard);
        }
      }
    }
    for (const giTop of palette.gi) for (const giPants of palette.gi) {
      const outfit = studioLook({ ...preset, giTop, giPants }, rank);
      assert.equal(outfit.jacket, giTop);
      assert.equal(outfit.pants, giPants);
      assert.equal(outfit.face, base.face);
      assert.equal(outfit.nativeTake, base.nativeTake);
    }
  }
  assert.equal(beards.size, 13 * 4 + 6);
  assert.deepEqual(styles, new Set(Object.keys(groomTones)));
  for (const style of styles) {
    const { source, knots: [low, mid, high] } = groomTones[style];
    assert.ok(crowns[source] && low >= 0 && mid > low && high > mid && high <= 255, style);
  }
  for (const name of sheets) {
    for (const face of faces) verifyWebP('heads/' + face, name);
    for (const style of styles) verifyWebP('styles/' + style, name);
    for (const path of beards) verifyWebP('beards/' + path, name);
  }
});

test('changing only the gi retains the captured head and respects the displayed belt', () => {
  const alternate = studioLook({ ...fighter, giTop: '#b61f2b' }, { belt: 'blue', stripes: 3 });
  assert.equal(alternate.capturedHead, true);
  assert.equal(alternate.belt, '#2368ff');
  assert.equal(alternate.stripes, 3);
  assert.equal(studioLook({ ...fighter, athleteFace: 'dean' }, rank).capturedHead, false);
  assert.equal(studioLook({ ...fighter, athleteHair: 'shaved' }, rank).capturedHead, false);
});

test('native head takes cover all registered cameras and preserve separate style choices', () => {
  const dean = { look: 'unreal', athleteFace: 'dean', athleteHair: 'coil-buzz' };
  assert.equal(studioLook(dean, rank).nativeTake, 'dean');
  assert.equal(studioLook({ ...dean, athleteBeard: 'stubble' }, rank).nativeTake, 'dean-stubble');
  assert.equal(studioLook({ ...dean, athleteHair: 'fringe' }, rank).nativeTake, 'dean-fringe');
  const bearded = { look: 'unreal', athleteFace: 'isaiah' };
  assert.equal(studioLook(bearded, rank).nativeTake, 'isaiah');
  for (const choice of ['none', 'goatee', 'moustache']) {
    assert.equal(studioLook({ ...bearded, athleteFacialHair: choice }, rank).nativeTake, null);
  }
  assert.equal(studioLook(fighter, rank).nativeTake, null);
  for (const id of Object.values(nativeTakes)) {
    for (const pitch of [-8, 0, 10, 20, 30]) {
      for (let angle = 0; angle < 360; angle += pitch ? 180 : 60) {
        const { name } = sheetFor(pitch, angle);
        verifyWebP('native/' + id, name);
      }
    }
  }
});

test('custom facial hair preserves the portrait color and underlying haircut', () => {
  const grey = { look: 'unreal', athleteFace: 'dean', athleteHair: 'fringe', athleteHairColor: 'grey',
    athleteFacialHair: 'stubble', athleteBeard: 'stubble', athleteHairStyled: true };
  const result = studioLook(grey, rank);
  assert.equal(result.baseTake, 'dean-fringe-grey');
  assert.equal(result.beard, 'stubble-grey');
  assert.equal(result.nativeTake, null);
  const beard = studioLook({ ...grey, athleteFace: 'isaiah', athleteFacialHair: 'short-beard' }, rank);
  assert.equal(beard.beard, 'short-beard');
  assert.equal(beard.face, 'isaiah');
  assert.equal(beard.color, 'grey');
  assert.equal(studioLook({ ...grey, athleteFace: 'isaiah', athleteFacialHair: null }, rank).face, 'isaiah-authored');
  const fade = { look: 'unreal', athleteFace: 'omari', athleteHair: 'curly-fade', athleteFacialHair: 'goatee' };
  assert.equal(studioLook(fade, rank).hair, 'omari-fade');
  assert.equal(studioLook({ ...fade, athleteHairStyled: true }, rank).hair, 'curly-fade');
});

function verifyWebP(folder, name) {
  const path = '../public/assets/profile-orbit/' + folder + '/' + name + '.webp';
  const file = readFileSync(new URL(path, import.meta.url));
  assert.equal(file.toString('ascii', 8, 12), 'WEBP', path);
  assert.equal(file.readUInt32LE(4) + 8, file.length, path);
  if (/^(styles|heads)\//.test(folder)) {
    // Preserve twelve full 416 × 448 Unreal camera crops for close inspection.
    assert.equal(file.toString('ascii', 12, 16), 'VP8X', path);
    assert.equal(file.readUIntLE(24, 3) + 1, 4 * 416, path);
    assert.equal(file.readUIntLE(27, 3) + 1, 3 * 448, path);
  }
}

test('Pages streams full-resolution layers from its own commit and keeps level clothing local', () => {
  const sha = '1234567890'.repeat(4);
  for (const path of ['heads/aoi/0-000.webp', 'native/dean/10-000.webp', 'beards/dean/stubble/0-000.webp',
    'styles/fringe/0-000.webp', 'cloth/-8-000.webp', 'cloth/30-315.webp']) {
    const local = '/assets/profile-orbit/' + path;
    assert.equal(profileAsset(path, ''), local);
    assert.equal(profileAsset(path, 'main'), local);
    assert.equal(profileAsset(path, sha), 'https://raw.githubusercontent.com/bcastle1/Jiu-Quest/' + sha + '/public' + local);
  }
  for (const path of ['cameron/20-015.webp', 'cloth/0-035.webp']) {
    assert.equal(profileAsset(path, sha), '/assets/profile-orbit/' + path);
  }
});

test('interchangeable hair retains the original hue and coverage without dye', () => {
  const pixel = new Uint8ClampedArray([170, 128, 72, 157, 123, 111, 86, 0]);
  shadeProfileHair(pixel, [0, 9, 60], null);
  assert.deepEqual([...pixel], [105, 56, 16, 157, 123, 111, 86, 0]);
});

test('each transferable cut uses the original portrait palette, including detail in deep shadow', () => {
  for (const [cut, { knots }] of Object.entries(groomTones)) {
    const bytes = knots.map(x => Math.round(255 * (x / 255) ** (1 / 2.2)));
    for (const [color, ramp] of Object.entries(hairTones)) {
      const pixels = new Uint8ClampedArray(bytes.flatMap(v => [v, v, v, 223]));
      shadeProfileHair(pixels, knots, color);
      for (let j = 0; j < 3; j++) {
        assert.equal(pixels[j * 4 + 3], 223);
        for (let c = 0; c < 3; c++) {
          assert.ok(Math.abs(pixels[j * 4 + c] - ramp[j][c]) <= 6, cut + ' ' + color);
        }
      }
    }
  }
  const dim = new Uint8ClampedArray([8, 8, 8, 255, 11, 11, 11, 255]);
  shadeProfileHair(dim, groomTones['360-waves'].knots, 'blond');
  assert.ok(dim[0] < dim[4], 'subpixel shadow levels survive transfer to light hair');
});

function hairPatch(reverse = false) {
  const pixels = new Uint8ClampedArray(32 * 24 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const x = (i / 4) % 32, y = Math.floor(i / 128);
    const position = reverse ? 31 - x : x;
    const v = 18 + position * 4 + (position * 19 + y * 13) % 55;
    pixels.set([v + 14, v, v - 12, y === 0 ? 0 : y === 23 ? x * 8 : 255], i);
  }
  return pixels;
}

test('the chosen portrait guides shine while the camera keeps the strand edges and color', () => {
  const reference = hairPatch();
  const target = measurePortraitShine(reference, 32, true);
  const view = hairPatch(true);
  const before = measurePortraitShine(view, 32);
  const scores = new Uint16Array(32 * 24);
  matchPortraitShine(view, 32, target, scores);
  const after = measurePortraitShine(view, 32);
  assert.ok(Math.abs(after.x - target.x) < Math.abs(before.x - target.x) / 2);
  assert.ok(Math.abs(after.mid + after.span - target.mid - target.span) <= 2);
  const original = hairPatch(true);
  for (let i = 0; i < view.length; i += 4) {
    assert.equal(view[i + 3], original[i + 3]);
    if (!view[i + 3]) assert.deepEqual(view.slice(i, i + 3), original.slice(i, i + 3));
    else assert.ok(view[i] > view[i + 1] && view[i + 1] > view[i + 2]);
  }
  // Crossing the seam must not depend on the previous frame's scores.
  matchPortraitShine(hairPatch(), 32, target, scores);
  matchPortraitShine(original, 32, target, scores);
  assert.deepEqual(original, view);
  assert.deepEqual(reference, hairPatch());
});

test('a missing, sparse or flat swatch leaves the original Unreal shading intact', () => {
  const target = measurePortraitShine(hairPatch(), 32);
  const view = hairPatch(true);
  matchPortraitShine(view, 32, null);
  assert.deepEqual(view, hairPatch(true));
  for (const blank of [new Uint8ClampedArray(256), new Uint8ClampedArray(256).fill(255), hairPatch().slice(128, 256)]) {
    const before = blank.slice();
    assert.equal(measurePortraitShine(blank, 32), null);
    matchPortraitShine(blank, 32, target, new Uint16Array(blank.length / 4));
    assert.deepEqual(blank, before);
  }
});

for (const style of ['brush-cut', 'twisted-braids', 'layered-bob']) {
  test(`side light follows both portrait directions on dyed and natural ${style} hair`, () => {
    const scores = new Uint16Array(32 * 24);
    for (const reverse of [false, true]) {
      for (const dyed of [false, true]) {
        const target = measurePortraitShine(hairPatch(reverse), 32, dyed);
        const frame = hairPatch(!reverse);
        matchPortraitShine(frame, 32, target, scores, style);
        const result = measurePortraitShine(frame, 32);
        assert.ok(Math.abs(result.focusX - target.focusX) * 32 < .5, 'horizontal reflection within a half pixel');
        assert.ok(Math.abs(result.focusY - target.focusY) * 24 < .5, 'vertical reflection within a half pixel');
        assert.ok(result.strength > .5 * target.strength, 'keep a visible highlight');
      }
    }
  });
}

test('glints preserve hair coverage and do not depend on the previous angle', () => {
  const target = measurePortraitShine(hairPatch(), 32, true);
  const original = hairPatch(true);
  const scores = new Uint16Array(32 * 24);
  for (const style of ['braided-updo', 'twisted-braids', 'short-casual', 'swept-up', 'brush-cut']) {
    const frame = original.slice();
    matchPortraitShine(frame, 32, target, scores, style);
    for (let i = 0; i < frame.length; i += 4) {
      assert.equal(frame[i + 3], original[i + 3], style + ' coverage');
      if (!original[i + 3]) assert.deepEqual(frame.slice(i, i + 3), original.slice(i, i + 3));
      else assert.ok(frame[i] > frame[i + 1] && frame[i + 1] > frame[i + 2], style + ' hue');
    }
    matchPortraitShine(hairPatch(), 32, target, scores, style);
    const revisit = original.slice();
    matchPortraitShine(revisit, 32, target, scores, style);
    assert.deepEqual(revisit, frame, style + ' changed after rotation');
  }
});

test('the broad light can move vertically without pulling a bright lock off the temple', () => {
  function swatch(reverse) {
    const data = new Uint8ClampedArray(40 * 32 * 4);
    for (let i = 0; i < data.length; i += 4) {
      const x = (i / 4) % 40, y = Math.floor(i / 160);
      const row = reverse ? 31 - y : y;
      // The same bright lock stays at the temple. The softer band moves.
      const value = x >= 36 && y >= 9 && y < 23 ? 143 + (x + y) % 11
        : 28 + (x * 17 + row * 5) % 31 + (row > 15 ? 10 : 0);
      data.set([value + 5, value, value - 4, 255], i);
    }
    return data;
  }
  for (const reverse of [false, true]) {
    const portrait = measurePortraitShine(swatch(reverse), 40, true);
    const data = swatch(!reverse);
    const before = measurePortraitShine(data, 40);
    matchPortraitShine(data, 40, portrait, new Uint16Array(40 * 32), 'brush-cut');
    const after = measurePortraitShine(data, 40);
    assert.ok(Math.abs(before.shadeY - portrait.shadeY) > .1);
    assert.ok(Math.abs(after.shadeY - portrait.shadeY) * 32 < .5, 'fill within half a pixel');
    assert.ok(Math.abs(after.focusY - portrait.focusY) * 32 < .1, 'glint height preserved');
    assert.ok(Math.abs(after.focusX - portrait.focusX) * 40 < .1, 'glint width position preserved');
    assert.equal(after.mid, portrait.mid);
    assert.equal(after.span, portrait.span);
  }
});
