import assert from 'node:assert/strict';
import test from 'node:test';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import { crosses, load, mesh } from './helpers/studySurface.js';

// Use the complete triangles, including the rolled hems and inner lining.
// The two legs join at the seat, so test each shin against the other leg
// through the upper thigh. The calf can fold against its own thigh at the
// knee, but its open cuff must remain clear.
test('both fighters keep their feet, shins and trouser cuffs separate in every take', () => {
  const legs = [1, -1].map(side => {
    const section = (name, lo, hi) => mesh(name, {
      select: (x, y, z) => x * side > 0 && z >= lo && z < hi,
    });
    return {
      foot: section('body', -5, 50),
      instep: section('body', -5, 9),
      cuff: section('pants', 0, 24),
      shin: section('pants', 0, 56),
      thigh: section('pants', 56, 96),
      upper: section('pants', 64, 96),
    };
  });
  const [left, right] = legs;
  const checks = [
    [left.shin, right.shin, 'shins'],
    [left.foot, right.foot, 'feet'],
  ];
  for (const [i, limb] of legs.entries()) {
    const other = legs[1 - i];
    const side = i ? 'right' : 'left';
    checks.push(
      [limb.instep, limb.shin, side + ' foot and own trouser leg'],
      [limb.cuff, limb.upper, side + ' cuff and folded thigh'],
      [limb.shin, other.thigh, side + ' shin and opposite thigh'],
      [limb.foot, other.shin, side + ' foot and opposite shin'],
      [limb.foot, other.thigh, side + ' foot and opposite thigh'],
    );
  }
  const panels = legs.flatMap(leg => Object.values(leg));
  let checked = 0;
  const takes = Object.keys(assets).filter(name => name.startsWith('take-'));
  for (const id of takes) {
    const bytes = load(id), count = bytes.readUInt32LE(8);
    const poses = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + 16 * count, count * 134 * 12);
    for (let f = 0; f < count; f++) for (const actor of [0, 1]) {
      const pose = poses.subarray((134 * f + 65 * actor) * 12);
      for (const part of panels) part.skin(pose);
      for (const [a, b, name] of checks) {
        assert.ok(!crosses(a, b), id + ' frame ' + f + ' actor ' + actor + ' crossed ' + name);
      }
      checked++;
    }
  }
  assert.ok(takes.length >= 20 && checked >= 2 * 3437);
});
