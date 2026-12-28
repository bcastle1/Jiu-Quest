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
      for (let p = 0; p < data.length; p += 4) data.set([...source, 255], p);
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
