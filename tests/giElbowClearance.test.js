import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Box3, Ray, Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import guards from '../src/unreal/stanceAssets.json' with { type: 'json' };
import { prepareSleeves, sleeveContacts } from '../src/unreal/sleeveBend.js';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const load = key => gunzipSync(read('public/assets/study-cast/' + key));
const table = read('unreal/ArmbarWeb/Source/ArmbarWeb/SleeveContacts.inl').toString();
const jacket = load(assets.jacket);
const count = jacket.readUInt32LE(0);
const rest = new Float32Array(count*3), normals = new Float32Array(count*3);
const joints = new Uint16Array(count*4), weights = new Float32Array(count*4);
for (let i = 0; i < count; i++) {
  const at = 8+i*52;
  for (let k = 0; k < 3; k++) {
    rest[3*i+k] = jacket.readFloatLE(at+4*k);
    normals[3*i+k] = jacket.readFloatLE(at+12+4*k);
  }
  for (let k = 0; k < 4; k++) {
    joints[4*i+k] = jacket.readUInt16LE(at+28+2*k);
    weights[4*i+k] = jacket.readFloatLE(at+36+4*k);
  }
}
const index = new Uint32Array(jacket.buffer,jacket.byteOffset+8+52*count,jacket.readUInt32LE(4));

// Sample the outside panels, excluding the lining and the rolled cuff.
function panel(side) {
  const faces = [], seams = new Map();
  function weld(j) {
    const key = rest.subarray(j*3,j*3+3).join(',');
    if (!seams.has(key)) seams.set(key,j);
    return seams.get(key);
  }
  for (let i = 0; i < index.length; i += 3) {
    const ids = [...index.subarray(i,i+3)];
    if (ids.some(j => {
      const x = side*rest[3*j];
      const outward = (rest[3*j+1]+39.25)*normals[3*j+1]+(rest[3*j+2]-141.5)*normals[3*j+2];
      return x < 25 || x > 62 || outward < 0;
    })) continue;
    faces.push({ids: ids.map(weld), points: ids.map(() => new Vector3()), bounds:new Box3()});
  }
  assert.ok(faces.length > 1800);
  return faces;
}

const ray = new Ray(), hit = new Vector3();
function crosses(edges, [a,b,c]) {
  for (let i = 0; i < 3; i++) {
    const p = edges[i], q = edges[(i+1)%3];
    ray.origin.copy(p);
    ray.direction.subVectors(q,p).normalize();
    // UV splits and adjacent edges meet at their ends. Count only a cut
    // through the interior of a segment, in either winding direction.
    if (ray.intersectTriangle(a,b,c,false,hit) &&
        hit.distanceTo(p) > .0001 && hit.distanceTo(p) < p.distanceTo(q)-.0001) return true;
  }
  return false;
}

function checkPanel(faces, position, label) {
  for (const { ids, points, bounds } of faces) {
    ids.forEach((id,k) => points[k].fromArray(position,id*3));
    bounds.setFromPoints(points);
  }
  faces.sort((a,b) => a.bounds.min.x-b.bounds.min.x);
  for (let i = 0; i < faces.length; i++) {
    const a = faces[i];
    for (let j = i+1; j < faces.length; j++) {
      const b = faces[j];
      if (b.bounds.min.x > a.bounds.max.x) break;
      if (!a.bounds.intersectsBox(b.bounds) || a.ids.some(id => b.ids.includes(id))) continue;
      if (crosses(a.points,b.points) || crosses(b.points,a.points)) {
        assert.fail(label + ' sleeve crossing at ' + a.ids + ' and ' + b.ids);
      }
    }
  }
}

test('gi panels clear their own forearms through tight guards, twists and grips', () => {
  // The separate reinforcement strip sewn over the wrist starts at 62.25 cm.
  const panels = [panel(1), panel(-1)];
  const position = rest.slice(), normal = normals.slice();
  const drape = prepareSleeves(position,normal,index,joints,weights);
  let grips = 0;
  for (const [name,frame,actor = 0] of [
    ...Object.keys(guards.files).map(id => [id,0]),
    ['sambo',17], ['boxing',27], ['straight-armlock-guard',83],
    ['triangle-choke',62], ['elevator-sweep',82,1], ['elevator-sweep',96,1],
    ['trap-roll-escape',89,1], ['hip-toss',14], ['straight-armlock-mount',300],
  ]) {
    const guard = Object.hasOwn(guards.files,name);
    const data = load(guard ? guards.files[name] : assets['take-'+name]);
    const offset = guard ? 0 : 104+data.readUInt32LE(8)*16;
    const pose = new Float32Array(data.buffer,data.byteOffset+offset,(data.length-offset)/4);
    const pressure = sleeveContacts(table,name)[frame]?.[actor];
    const base = (frame*(guard ? 67 : 134)+65*actor)*12;
    drape(pose,base,pressure);
    // A tucked elbow used to drag the flared skirt up to the forearm in
    // Karate. Below the ribs, every wide panel must follow only its bones.
    let checked = 0;
    for (let i = 0; i < rest.length; i += 3) {
      if (Math.abs(rest[i]) <= 16 || rest[i+2] > 130) continue;
      for (let k = 0; k < 3; k++) {
        let expected = 0;
        for (let l = 4*i/3; l < 4*i/3+4; l++) {
          const j = base + 12*joints[l] + k*4;
          expected += weights[l]*(pose[j]*rest[i]+pose[j+1]*rest[i+1]+pose[j+2]*rest[i+2]+pose[j+3]);
        }
        assert.ok(Math.abs(position[i+k] - expected) < .0001, name + ' arm pulled the jacket at ' + i/3);
      }
      checked++;
    }
    assert.ok(checked > 500);
    for (const faces of panels) checkPanel(faces,position,name+' frame '+frame);
    assert.ok(position.every(Number.isFinite) && normal.every(Number.isFinite));
    if (!pressure) continue;
    grips++;
    const fitted = position.slice();
    drape(pose,base);
    assert.ok(fitted.some((v,i) => Math.abs(v-position[i]) > .001));
    // The baked grip correction eases off before the cuff and shoulder.
    for (let i = 0; i < position.length; i++) {
      const x = Math.abs(rest[i-i%3]);
      if (x <= 25 || x >= 63) assert.equal(fitted[i],position[i]);
    }
    drape(pose,base,pressure);
    assert.deepEqual(position,fitted,'scrubbing back to the same frame is deterministic');
  }
  assert.ok(grips >= 3,'pressure fits were read for Elevator Sweep, Trap & Roll and Hip Toss');
});
