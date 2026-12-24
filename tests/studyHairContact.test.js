import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { wristContacts } from '../src/unreal/wristVolume.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import { crosses, geometry, load, mesh } from './helpers/studySurface.js';

const names = Object.keys(assets);
const styles = names.filter(name => name.startsWith('hair-'));
const takes = names.filter(name => name.startsWith('take-'));

test('hair roots stay on the skull while loose hair can move independently', () => {
  assert.ok(styles.length >= 17);
  let movable = 0;
  for (const name of styles) {
    const { count, v, joints, indices } = geometry(name);
    assert.ok(indices.length > 18000);
    // The first 785 vertices form the common scalp cap. The four
    // closest cuts contain only a cap with higher tessellation.
    let flexible = false;
    const cap = count === 3841 ? count : 785;
    for (let i = 0; i < count; i++) {
      let total = 0, scalp = 0;
      for (let k = 0; k < 4; k++) {
        const weight = v[i * 13 + 9 + k], joint = joints[i * 26 + 14 + k];
        assert.ok(weight >= 0 && (weight === 0 || joint === 54 || joint === 0), name);
        total += weight;
        if (joint === 54) scalp += weight;
      }
      assert.ok(Math.abs(total - 1) < 1e-6 && scalp > 0, name);
      if (i < cap) assert.equal(scalp, 1, name + ' displaced a root');
      else if (scalp < 1) flexible = true;
    }
    if (flexible) movable++;
  }
  assert.ok(movable >= 13);
});

test('the loose bob clears both raised hairstyles through the Elevator Sweep turn', () => {
  const bob = mesh('hair-messy-bob');
  const styles = ['hair-braided-updo', 'hair-updo-buns'].map(name => mesh(name));
  const bytes = load('take-elevator-sweep'), frames = bytes.readUInt32LE(8);
  const poses = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames*16, frames*134*12);
  for (let f = 0; f < frames; f++) {
    const start = f*134*12;
    bob.skin(poses.subarray(start));
    for (const style of styles) {
      style.skin(poses.subarray(start + 65*12));
      assert.ok(!crosses(bob, style), `Elevator Sweep frame ${f} crossed ${style.name}`);
    }
  }
});

test('the right cuff clears the partner’s hair as the Triangle Choke closes', () => {
  const calf = mesh('pants', { select: (x, y, z) => x < 0 && z < 53 });
  const cuts = ['hair-straight-bangs', 'hair-curly-bob'].map(name => mesh(name));
  const bytes = load('take-triangle-choke'), frames = bytes.readUInt32LE(8);
  const poses = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames*16, frames*134*12);
  for (let f = 144; f < frames; f++) {
    const start = f*134*12;
    calf.skin(poses.subarray(start));
    for (const cut of cuts) {
      cut.skin(poses.subarray(start + 65*12));
      assert.ok(!crosses(calf, cut), `frame ${f + 1} cuff crossed ${cut.name}`);
    }
  }
});

test('posed hair clears both gis, hands and feet through every technique', () => {
  assert.ok(takes.length >= 20);
  assert.ok(takes.includes('take-guillotine-defense') && takes.includes('take-straight-armlock-mount'));
  const grips = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/WristContacts.inl', import.meta.url), 'utf8');
  const fringe = mesh('hair-fringe');
  const hair = styles.filter(name => name !== fringe.name).map(name => mesh(name));
  const parts = [0, 1].map(() => ['jacket', 'pants', 'belt', 'body', 'face-original'].map(name => mesh(name)));
  const pair = [new Float32Array(67*12), new Float32Array(67*12)];
  let sample = 0, sweeps = 0;
  for (const id of takes) {
    const volume = wristContacts(grips, id.slice(5));
    const bytes = load(id), frames = bytes.readUInt32LE(8);
    assert.equal(bytes.length, 104 + frames * (16 + 134*48));
    const all = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + frames*16, frames*134*12);
    assert.ok(frames > 0 && all.every(Number.isFinite));
    for (let f = 0; f < frames; f++) {
      // The loose-hair transform may compress and slide around the head.
      // Its pivot must follow the skull even on frames between mesh probes.
      for (const actor of [0, 1]) {
        const start = (f * 134 + 65 * actor) * 12;
        const pivot = k => -33.2 * all[k + 1] + 164.2 * all[k + 2] + all[k + 3];
        const delta = k => pivot(start + k) - pivot(start + k + 54 * 12);
        assert.ok(Math.hypot(delta(0), delta(4), delta(8)) < 8,
          id + ' frame ' + f + ' actor ' + actor + ' displaced the hair pivot');
      }

      // Sample every frame through both choke contacts and the step over
      // the head. The rolled sleeve can catch even short hair at the temple.
      const close = (id === 'take-guillotine-defense' && f >= 154 && f <= 179)
        || (id === 'take-rear-naked-choke' && f >= 86 && f <= 113)
        || (id === 'take-straight-armlock-mount' && f >= 200 && f <= 244);
      const elbowEscape = id === 'take-elbow-escape-fish-hook' && f === 155;
      // The shin passes the temple between samples during Headlock Escape.
      const shin = id === 'take-headlock-escape-2' && f === 66;
      if (f % 8 && f !== frames-1 && !close && !elbowEscape && !shin) continue;
      const sweep = shin || (id === 'take-guillotine-defense' && f === 164)
        || (id === 'take-rear-naked-choke' && [103,111,112].includes(f))
        || (id === 'take-straight-armlock-mount' && (f === 212 || f === 231));
      if (sweep) sweeps++;
      const cuts = sweep ? hair : [hair[sample++ % hair.length]];
      for (const actor of [0, 1]) {
        const start = (f*134+65*actor)*12, eyes = (f*134+130+2*actor)*12;
        pair[actor].set(all.subarray(start, start+65*12));
        pair[actor].set(all.subarray(eyes, eyes+24), 65*12);
        for (const part of parts[actor]) part.skin(pair[actor], undefined, volume[f]?.[actor]);
      }
      // These two cuts brush past each other as the heads turn.
      if (elbowEscape) {
        const bob = hair.find(h => h.name === 'hair-messy-bob');
        const braids = hair.find(h => h.name === 'hair-twisted-braids');
        bob.skin(pair[0]);
        braids.skin(pair[1]);
        assert.ok(!crosses(bob, braids), 'Elbow Escape frame 155 hair crossing');
      }
      for (const actor of [0, 1]) {
        fringe.skin(pair[actor]);
        for (const cut of cuts) cut.skin(pair[actor]);
        for (const other of [0, 1]) {
          for (const part of parts[other]) {
            if (actor === other && part.name === 'face-original') continue;
            for (const style of [fringe, ...cuts]) {
              if (crosses(style, part)) {
                assert.fail(id + ' frame ' + f + ' actor ' + actor + ' ' + style.name + ' crossed actor ' + other + ' ' + part.name);
              }
            }
          }
        }
        for (const cut of cuts) {
          cut.skin(pair[1 - actor]);
          if (crosses(fringe, cut)) {
            assert.fail(id + ' frame ' + f + ' actor ' + actor + ' fringe crossed opposing ' + cut.name);
          }
        }
      }
    }
  }
  assert.ok(sample >= hair.length);
  assert.equal(sweeps, 7);
});
