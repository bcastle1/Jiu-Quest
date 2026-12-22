import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import stances from '../src/unreal/stanceAssets.json' with { type: 'json' };
import { fitStanceCollar } from '../src/unreal/stanceCollar.js';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';

function unpack(id, library = assets) {
  return gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + library[id], import.meta.url)));
}

// Same 52-byte vertex and four joint weights as the UE and inline players.
// Keep Unreal axes here so the wardrobe, collar and pose data agree.
function vertices(id, data = unpack(id)) {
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

function standingPart(name) {
  const source = unpack(name);
  const bytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
  const fitted = fitStanceCollar(name, bytes);
  assert.deepEqual(Buffer.from(bytes), source, name + ' changed the shared technique wardrobe');
  assert.equal(fitStanceCollar(name, bytes), fitted, name + ' should reuse the same fit for both actors');
  return vertices(name, Buffer.from(fitted));
}

test('the standing fit stays local to the neckline and preserves normalized skin weights', () => {
  for (const name of ['body', 'jacket']) {
    const before = vertices(name), after = standingPart(name);
    let changed = 0;
    after.forEach((v, i) => {
      const prev = before[i];
      if (Math.abs(prev.x) > 12 || prev.y < -39 || prev.z < 124) assert.deepEqual(v, prev);
      if (v.z !== prev.z) changed++;
      assert.ok(v.weights.every(w => w >= 0 && w <= 1));
      assert.ok(Math.abs(v.weights.reduce((sum, w) => sum + w, 0) - 1) < .001);
    });
    assert.ok(changed > 0, name);
  }
});

test('both front lapels stay below the chin without stretching in any guard or greeting frame', () => {
  const jacket = standingPart('jacket');
  // Inside lip and the two ends of a seam across the old head/chest weight jump.
  const lapels = [[3443, 3465, 3478], [3756, 3786, 3798]];
  for (const id of Object.keys(stances.files)) {
    const data = unpack(id, stances.files);
    const poses = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    for (let start = 0; start < poses.length; start += 67 * 12) {
      const frame = poses.subarray(start);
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
  const jacket = vertices('jacket');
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
