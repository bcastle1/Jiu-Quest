import test from 'node:test';
import assert from 'node:assert/strict';
import { paintLegHookBelts } from '../src/unreal/legHookBelt.js';

// A uniform blue sample isolates the two registration windows from video
// compression. The browser suite checks the actual poster and decoded frames.
function paint(frame, stripes = 0, source = [4, 43, 108]) {
  let sample;
  const ctx = {
    getImageData(left, top, width, height) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let p = 0; p < data.length; p += 4) {
        const pixel = typeof source === 'function'
          ? source(left + (p / 4) % width, top + Math.floor(p / 4 / width)) : source;
        data.set([...pixel, 255], p);
      }
      return { data, width, height };
    },
    putImageData({ data, width }, left, top) {
      sample = (x, y) => {
        const index = 4 * ((y - top) * width + x - left);
        return [...data.slice(index, index + 3)];
      };
    },
  };
  paintLegHookBelts(ctx, frame, { belt: 'purple', stripes }, { belt: 'brown', stripes: 4 - stripes });
  return sample;
}

test('Leg Hook keeps each wrap on its athlete through the turn and landing', () => {
  for (const [frame, player, rival] of [
    [0, [732, 287], [820, 267]],
    [48, [786, 297], [898, 274]],
    [58, [906, 316], [874, 301]],
    [90, [745, 378], [692, 442]],
  ]) {
    const read = paint(frame);
    const [r, g, b] = read(...player);
    assert.ok(b > r && r > g, 'purple player at frame ' + frame);
    const [red, green, blue] = read(...rival);
    assert.ok(red > green && green > blue, 'brown rival at frame ' + frame);
  }
  assert.equal(paint(99), undefined);
});

test('Leg Hook shows independent stripe counts and an empty black panel at zero', () => {
  for (let count = 0; count <= 4; count++) {
    for (const [frame, x, y, length, expected] of [[48, 844, 316, 21, 4 - count], [58, 954, 381, 21, count]]) {
      const read = paint(frame, count);
      const line = Array.from({ length }, (_, k) => read(x, y + k)[0]);
      const tape = line.filter((red, i) => red > 120 && !(line[i - 1] > 120));
      assert.equal(tape.length, expected, 'frame ' + frame);
      assert.ok(line.some(red => red < 25), 'black panel under the tape');
    }
  }
});

test('Leg Hook preserves an occluding hand, both jackets and the mat', () => {
  for (const source of [[166, 92, 56], [194, 188, 176], [8, 19, 48], [110, 118, 95]]) {
    const read = paint(48, 2, source);
    assert.deepEqual(read(844, 324), source);
    assert.deepEqual(read(786, 297), source);
  }
});

test('Leg Hook removes old blue from mixed edge pixels only beside the belt', () => {
  // Samples from the decoded opening at the top and underside of the wrap.
  const jacket = [145, 143, 139], navy = [8, 19, 48], edge = [130, 145, 163];
  const read = paint(0, 0, (x, y) => {
    if (x === 730) return ({
      275: edge, 282: edge, 284: [4, 43, 108], 292: [8, 36, 88], 294: [0, 13, 34],
    })[y] ?? jacket;
    if (x === 820) return ({ 264: [0, 34, 89], 265: [4, 43, 98], 266: [0, 21, 60] })[y] ?? navy;
    return jacket;
  });
  assert.deepEqual(read(730, 275), edge, 'isolated blue-gray fabric is untouched');
  assert.deepEqual(read(730, 283), jacket);
  assert.deepEqual(read(730, 294), [11, 11, 11], 'the shadow stays dark without the old blue');
  assert.deepEqual(read(820, 263), navy);
  const [r, g, b] = read(730, 282);
  assert.ok(b > r && r > g, 'the mixed player edge uses purple');
  const [red, green, blue] = read(820, 266);
  assert.ok(red > green && green > blue, 'the rival edge uses brown');
});
