import { wristContacts } from '../src/unreal/wristVolume.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sleeveContacts } from '../src/unreal/sleeveBend.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import { crosses, load, mesh } from './helpers/studySurface.js';

test('both athletes clear the opposing body, head and draped gi in every technique frame', () => {
  const table = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/SleeveContacts.inl', import.meta.url), 'utf8');
  const grips = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/WristContacts.inl', import.meta.url), 'utf8');
  const takes = Object.keys(assets).filter(name => name.startsWith('take-'));
  const parts = [0, 1].map(() => ['jacket', 'pants', 'belt', 'body', 'face-original']
    .map(name => mesh(name, { drape: true })));
  const pose = new Float32Array(67*12);
  let checked = 0;
  for (const id of takes) {
    const bytes = load(id), frames = bytes.readUInt32LE(8);
    const volume = wristContacts(grips, id.slice(5));
    const pressure = sleeveContacts(table, id.slice(5));
    assert.equal(bytes.readUInt32LE(24), 134);
    assert.equal(bytes.length, 104 + frames * (16 + 134*48));
    const all = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames*16, frames*134*12);
    assert.ok(frames > 0 && all.every(Number.isFinite));
    for (let f = 0; f < frames; f++) {
      // Each athlete's eye controls follow both 65-joint body tracks.
      for (const actor of [0, 1]) {
        const start = (f*134 + 65*actor)*12, eyes = (f*134 + 130 + 2*actor)*12;
        pose.set(all.subarray(start, start+65*12));
        pose.set(all.subarray(eyes, eyes+24), 65*12);
        for (const part of parts[actor]) part.skin(pose, pressure[f]?.[actor], volume[f]?.[actor]);
      }
      for (const a of parts[0]) for (const b of parts[1]) {
        assert.ok(!crosses(a, b), id + ' frame ' + f + ' lead ' + a.name + ' crossed partner ' + b.name);
      }
      checked++;
    }
  }
  assert.ok(takes.length >= 20 && checked >= 3437);
});
