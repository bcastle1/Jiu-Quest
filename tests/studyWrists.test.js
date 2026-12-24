import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import { wristContacts } from '../src/unreal/wristVolume.js';
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import { bodyWrists, geometry, load } from './helpers/studySurface.js';

const table = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/WristContacts.inl',import.meta.url),'utf8');
const { count, v } = geometry('body');
const points = new Float32Array(count*3);
const wrists = bodyWrists(points);
// Take two diameters of the actual skin ring 3.2 mm up the forearm. Check
// their perpendicular separation too, so a flattened oval cannot pass by
// being wide along a single diagonal.
const rings = [1,-1].map(sign => {
  const ids = wrists.vertices.filter(i => Math.abs(sign*v[i*13] - 70.32873) < .005);
  assert.ok(ids.length > 35);
  const extreme = (k,s) => ids.reduce((a,b) => s*v[a*13+k] > s*v[b*13+k] ? a : b);
  const diameters = [1,2].map(k => [extreme(k,1),extreme(k,-1)]);
  const y = new Vector3(), z = new Vector3(), tmp = new Vector3();
  return () => {
    for (const [index, [a,b]] of diameters.entries()) {
      (index ? z : y).fromArray(points,3*a).sub(tmp.fromArray(points,3*b));
    }
    const width = y.length(), depth = z.length();
    return [width,depth,tmp.crossVectors(y,z).length()/Math.max(width,depth)];
  };
});

// The support hand can post with nearly a right angle at the wrist. A grip
// can compress the skin, but cannot collapse it into the cuff.
test('both wrists keep their thickness through every paired frame and stance', () => {
  function check(name, bytes, offset, stride) {
    const m = new Float32Array(bytes.buffer, bytes.byteOffset+offset, (bytes.length-offset)/4);
    const pressure = wristContacts(table, name);
    for (let row = 0; row < m.length; row += stride*12) {
      const frame = row/(stride*12);
      for (let actor = 0; actor < (stride === 134 ? 2 : 1); actor++) {
        const strength = pressure[frame]?.[actor];
        wrists.pose(m, row+actor*65*12, strength);
        for (const [side,measure] of rings.entries()) {
          const [width, depth, thickness] = measure();
          const label = `${name} frame ${frame} actor ${actor} ${side ? 'right' : 'left'}`;
          assert.ok(width < 6.3 && depth < 5.5, label + ' swelled past the palm');
          assert.ok(thickness > (strength?.[side] < 1 ? 2.5 : 4.4), label + ' wrist flattened');
        }
        for (const i of wrists.vertices) {
          if (!(points[i*3+2] > -3)) assert.fail(name + ' wrist passed through the mat');
        }
      }
    }
  }
  for (const name of Object.keys(assets).filter(k => k.startsWith('take-'))) {
    const bytes = load(name);
    check(name.slice(5), bytes, 104+16*bytes.readUInt32LE(8), 134);
  }
  for (const [name,file] of Object.entries(stances.files)) {
    const bytes = gunzipSync(readFileSync(new URL('../public/assets/study-cast/'+file, import.meta.url)));
    check(name, bytes, 0, 67);
  }
});
