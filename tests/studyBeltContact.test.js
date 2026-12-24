import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sleeveContacts } from '../src/unreal/sleeveBend.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import { crosses, load, mesh } from './helpers/studySurface.js';

// Retain both sides of the lapels, lining, knot and hanging ends. The
// upper thigh can reach the knot from below when a guard folds closed.
test('the belt clears the jacket and trousers throughout both roles', () => {
  const table = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/SleeveContacts.inl', import.meta.url), 'utf8');
  const jacket = mesh('jacket', { drape: true });
  const pants = mesh('pants');
  const layers = ['belt', 'stripe-1', 'stripe-2', 'stripe-3', 'stripe-4'].map(key => mesh(key));
  const takes = Object.keys(assets).filter(key => key.startsWith('take-'));
  let checked = 0;
  for (const id of takes) {
    const data = load(id);
    const pressure = sleeveContacts(table, id.slice(5));
    const frames = data.readUInt32LE(8);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + 16 * frames, frames * 134 * 12);
    for (let f = 0; f < frames; f++) for (const actor of [0, 1]) {
      const pose = poses.subarray((134 * f + 65 * actor) * 12);
      for (const layer of layers) layer.skin(pose);
      for (const panel of [jacket, pants]) {
        panel.skin(pose, pressure[f]?.[actor]);
        for (const layer of layers) {
          assert.ok(!crosses(layer, panel), `${id} frame ${f} actor ${actor} ${layer.name} crossed ${panel.name}`);
        }
      }
      checked++;
    }
  }
  assert.ok(takes.length >= 20 && checked >= 2 * 3437);
});
