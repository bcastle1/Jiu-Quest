import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';

function unpack(id, library = assets) {
  return gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + library[id], import.meta.url)));
}

// Same 52-byte vertex and four joint weights as the UE and inline players.
// Keep Unreal axes here so the wardrobe, collar and pose data agree.
function vertices(id) {
  const data = unpack(id);
  return Array.from({ length: data.readUInt32LE(0) }, (_, i) => {
    const p = 8 + i * 52;
    return {
      x: data.readFloatLE(p), y: data.readFloatLE(p + 4), z: data.readFloatLE(p + 8),
      joints: [0, 1, 2, 3].map(k => data.readUInt16LE(p + 28 + k * 2)),
      weights: [0, 1, 2, 3].map(k => data.readFloatLE(p + 36 + k * 4)),
    };
  });
}

function skin(frame, actor, { x, y, z, joints, weights }) {
  const point = new Vector3();
  for (let i = 0; i < 4; i++) {
    const w = weights[i];
    if (!w) continue;
    const j = (actor * 65 + joints[i]) * 12;
    point.x += w * (frame[j] * x + frame[j+1] * y + frame[j+2] * z + frame[j+3]);
    point.y += w * (frame[j+4] * x + frame[j+5] * y + frame[j+6] * z + frame[j+7]);
    point.z += w * (frame[j+8] * x + frame[j+9] * y + frame[j+10] * z + frame[j+11]);
  }
  return point;
}

// Inside lip and the two ends of the former head/chest weight seam, on both sides.
const lapels = [[3443, 3465, 3478], [3756, 3786, 3798]];
const jacket = vertices('jacket');

// Inner lip and outer roll on each side, paired with the panel below them.
const sides = [[11288, 11146, 3.3, 4], [11176, 11098, 3.3, 4],
  [3128, 11144, 4, 4.5], [3076, 11100, 4, 4.5]];

function chestUp(frame, actor) {
  const j = (actor * 65 + 4) * 12;
  return new Vector3(frame[j+2], frame[j+6], frame[j+10]).normalize();
}

function checkSides(frame, actor, up, label) {
  for (const [edge, seam, maxRise, maxLength] of sides) {
    const delta = skin(frame, actor, jacket[edge]).sub(skin(frame, actor, jacket[seam]));
    assert.ok(delta.dot(up) < maxRise, label + ' raised collar at ' + edge);
    assert.ok(delta.length() < maxLength, label + ' stretched collar at ' + edge);
  }
}

test('the side rims lie near the shoulders and follow the neck through the nape', () => {
  // The supporting panel under the partner's grip in the elevator sweep.
  const panel = jacket[2948];
  assert.ok(panel.weights[panel.joints.indexOf(4)] > .55, 'rear seam pulled by the neck');
  for (const i of [11288, 11176, 3128, 3076, 11232]) {
    const v = jacket[i];
    assert.ok(v.z > 150.5 && v.z < 151.8, 'collar height at ' + i);
    assert.ok(v.weights[v.joints.indexOf(54)] < .05, 'head pulls up the rim at ' + i);
    assert.ok(v.weights[v.joints.indexOf(53)] > .6, 'neck loses the rim at ' + i);
  }
});

test('the shared wardrobe has one fitted collar with continuous throat coverage and normalized weights', () => {
  const body = vertices('body');
  for (const [lip] of lapels) {
    const v = jacket[lip];
    assert.ok(v.z > 148 && v.z < 149, 'lapel missing or fitted twice');
    assert.ok(v.weights[v.joints.indexOf(54)] < .25, 'lip still locked to the head');
  }
  assert.ok(body[159].y > -25 && body[159].y < -24, 'chest under the V');
  assert.ok(body[3].z > 154 && body[3].z < 155, 'neck overlaps the portrait');
  for (const part of [body, jacket]) {
    for (const v of part) {
      assert.ok(v.weights.every(w => w >= 0 && w <= 1));
      assert.ok(Math.abs(v.weights.reduce((sum, w) => sum + w, 0) - 1) < .001);
    }
  }
});

test('the collar stays low at the chin and shoulders in every guard and greeting frame', () => {
  for (const id of Object.keys(stances.files)) {
    const data = unpack(id, stances.files);
    const poses = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    for (let start = 0; start < poses.length; start += 67 * 12) {
      const frame = poses.subarray(start);
      checkSides(frame, 0, chestUp(frame, 0), id + ' frame ' + start / (67 * 12));
      const chin = skin(frame, 0, { x: 0, y: -24, z: 150, joints: [54], weights: [1] });
      for (const row of lapels) {
        const [lip, upper, lower] = row.map(i => skin(frame, 0, jacket[i]));
        const label = id + ' frame ' + start / (67 * 12) + ' lip ' + row[0];
        assert.ok(chin.z - lip.z > 1, label + ' raised to the jaw');
        assert.ok(upper.z < lip.z && lower.z < upper.z, label + ' folded back');
        assert.ok(upper.distanceTo(lower) < 5, label + ' stretched away from the chest');
      }
    }
  }
});

test('the lapels and side rims follow each fighter’s chest through every technique frame', () => {
  for (const key of Object.keys(assets).filter(key => key.startsWith('take-'))) {
    const data = unpack(key);
    const count = data.readUInt32LE(8);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + count * 16, count * 134 * 12);
    for (let f = 0; f < count; f++) {
      const frame = poses.subarray(f * 134 * 12);
      for (const actor of [0, 1]) {
        // A tucked chin can touch the gi. Check the slope along the sternum
        // so a roll or an inversion cannot disguise a flipped lapel.
        const up = chestUp(frame, actor);
        checkSides(frame, actor, up, `${key} frame ${f}, actor ${actor}`);
        for (const row of lapels) {
          const [lip, upper, lower] = row.map(i => skin(frame, actor, jacket[i]));
          const seam = upper.distanceTo(lower);
          const label = `${key} frame ${f}, actor ${actor}, lip ${row[0]}`;
          assert.ok(lip.dot(up) > upper.dot(up) && upper.dot(up) > lower.dot(up), label + ' folded back');
          assert.ok(seam > 1.9 && seam < 5, label + ' distorted seam ' + seam);
        }
      }
    }
  }
});

test('the nape and both sides of every neck stay inside the moving gi collar', () => {
  // The lower neck is behind the jaw and below 150 cm in the shared bind pose.
  // Include the diagonal folds that protruded during the Double Leg Takedown.
  const landmarks = [];
  for (const { id } of ATHLETE_FACES) {
    const base = vertices('face-' + id).filter(v => v.z < 150 && v.y < -34.7);
    assert.ok(base.length > 20, id);
    for (const v of base) {
      assert.ok(Math.hypot(v.x, v.y + 34.65) < 5.8, id + ' flared neck');
      assert.ok(v.weights[v.joints.indexOf(53)] > .4, id + ' rigid neck');
      assert.ok(Math.abs(v.weights.reduce((a, b) => a + b) - 1) < .001, id);
      landmarks.push({ id, point: v });
    }
  }

  // Measure in the moving collar plane, even when the player is upside down.
  const rim = [11288, 11176, 11232].map(i => jacket[i]); // left, right and rear inner lip
  const lower = [11146, 11098, 11047].map(i => jacket[i]);
  const takes = Object.keys(assets).filter(key => key.startsWith('take-'));
  assert.ok(takes.includes('take-double-leg-takedown'));
  for (const key of takes) {
    const data = unpack(key);
    const count = data.readUInt32LE(8);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + count * 16, count * 134 * 12);
    for (let f = 0; f < count; f++) {
      const frame = poses.subarray(f * 134 * 12);
      for (const actor of [0, 1]) {
        const [left, right, rear] = rim.map(v => skin(frame, actor, v));
        const center = left.clone().lerp(right, .5);
        const across = right.sub(center);
        const back = rear.sub(center);
        const up = new Vector3().crossVectors(back, across).normalize();
        // At the depth of the cut the jacket has already widened into the shoulders.
        const [lowerLeft, lowerRight, nape] = lower.map(v => skin(frame, actor, v));
        const origin = lowerLeft.clone().lerp(lowerRight, .5);
        const side = lowerRight.sub(origin).projectOnPlane(up);
        const rearward = nape.sub(origin).projectOnPlane(up);
        const halfWidth = side.length(), depth = rearward.length();
        const rimHeight = center.sub(origin).dot(up);
        side.normalize();
        rearward.normalize();
        for (const { id, point } of landmarks) {
          const local = skin(frame, actor, point).sub(origin);
          const height = local.dot(up) - rimHeight;
          const width = Math.abs(local.dot(side));
          const behind = local.dot(rearward);
          if (!(height < 0 && width < halfWidth && behind < depth)) {
            assert.fail(`${key} frame ${f}, actor ${actor}, ${id} neck at height ${height}, side ${width} / ${halfWidth}, rear ${behind} / ${depth}`);
          }
        }
      }
    }
  }
});

test('reclining fighters can lift the chin without losing a tuck during a hold or landing', () => {
  // Frame ranges are inclusive at 24 fps. Check the lead and partner roles
  // independently, including the change of position in the mounted arm lock.
  const free = [
    ['purple-omoplata', 0, 40, 108], ['triangle-choke', 0, 0, 256],
    ['kimura-guard', 0, 0, 20], ['elevator-sweep', 0, 0, 60],
    ['elbow-escape-fish-hook', 0, 302, 323], ['double-leg-takedown', 1, 94, 126],
    ['double-ankle-sweep', 0, 0, 48], ['double-ankle-sweep', 1, 98, 165],
    ['hook-sweep', 0, 60, 71], ['hook-sweep', 1, 101, 117],
    ['straight-armlock-mount', 1, 23, 139], ['straight-armlock-mount', 0, 246, 290],
  ];
  const tucked = [
    ['guillotine-defense', 0, 170, 190], ['straight-armlock-guard', 0, 8, 34],
    ['straight-armlock-mount', 1, 181, 239], ['double-leg-takedown', 1, 152, 189],
    ['double-ankle-sweep', 1, 70, 75],
  ];
  for (const ranges of [free, tucked]) for (const [slug, actor, first, last] of ranges) {
    const data = unpack('take-' + slug);
    const count = data.readUInt32LE(8);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + count * 16, count * 134 * 12);
    for (let f = first; f <= last; f++) {
      const frame = poses.subarray(f * 134 * 12);
      const up = chestUp(frame, actor);
      const head = (actor * 65 + 54) * 12;
      const axis = i => new Vector3(frame[head+i], frame[head+i+4], frame[head+i+8]);
      const pitch = Math.atan2(up.dot(axis(1)), up.dot(axis(2))) * 180 / Math.PI;
      const label = slug + ' frame ' + f + ' actor ' + actor;
      if (ranges === tucked) {
        assert.ok(pitch < -16, label + ' lost its tuck at ' + pitch);
        continue;
      }
      assert.ok(pitch > -12 && pitch < 0, label + ' head pitch ' + pitch);
      const chin = skin(frame, actor, { x: 0, y: -27, z: 149.6, joints: [54], weights: [1] });
      for (const [lip] of lapels) {
        const room = chin.clone().sub(skin(frame, actor, jacket[lip])).dot(up);
        // The lapel rises briefly as the grip closes just after the reference pose.
        let minimum = .8;
        if (slug === 'purple-omoplata') {
          minimum = f >= 55 && f <= 59 ? 1.4 : 1.5;
          if (f === 51) minimum = 1.6;
        }
        assert.ok(room > minimum, label + ' chin clearance ' + room);
      }
    }
  }
});

test('both athletes keep a supported neck and a clear chin through every paired technique', () => {
  const takes = Object.keys(assets).filter(key => key.startsWith('take-'));
  assert.ok(takes.includes('take-purple-omoplata') && takes.includes('take-straight-armlock-mount'));
  for (const key of takes) {
    const data = unpack(key);
    const count = data.readUInt32LE(8);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + count * 16, count * 134 * 12);
    for (let f = 0; f < count; f++) for (const actor of [0, 1]) {
      const frame = poses.subarray(f * 134 * 12);
      const label = key + ' frame ' + f + ' actor ' + actor;
      const point = (joint, y, z) => skin(frame, actor, { x: 0, y, z, joints: [joint], weights: [1] });
      const axis = (joint, column) => {
        const j = (actor * 65 + joint) * 12 + column;
        return new Vector3(frame[j], frame[j+4], frame[j+8]).normalize();
      };
      // Project onto this athlete's sternum, including when lying on the mat.
      // atan2 also detects a head that has tipped through vertical.
      const up = axis(4, 2);
      const pitch = Math.atan2(up.dot(axis(54, 1)), up.dot(axis(54, 2))) * 180 / Math.PI;
      const side = Math.asin(up.dot(axis(54, 0))) * 180 / Math.PI;
      const trapped = (key === 'take-guillotine-defense' && actor === 0) ||
        (key === 'take-guillotine-choke' && actor === 1);
      const reversal = key === 'take-trap-roll-escape' && actor === 0;
      assert.ok(pitch >= (trapped ? -32.1 : -23.1) && pitch <= (reversal ? 52.1 : 36.1),
        label + ' pitch ' + pitch);
      assert.ok(Math.abs(side) < 21.1, label + ' side bend ' + side);
      assert.ok(up.dot(axis(53, 2)) > .95, label + ' neck folded at the base');
      const length = point(54, -34.44, 156.977).distanceTo(point(53, -36.84, 149.047));
      assert.ok(length > 7.5 && length < 12, label + ' unsupported skull ' + length);

      // The chin underside is behind the lips on the portrait meshes.
      const chin = point(54, -27, 149.6);
      for (const [lip] of lapels) {
        const gap = chin.clone().sub(skin(frame, actor, jacket[lip])).dot(up);
        assert.ok(gap > 0, label + ' chin below lapel ' + lip + ' by ' + -gap + ' cm');
      }
    }
  }
});
