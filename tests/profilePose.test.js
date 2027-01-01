import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { studyLook } from '../src/unreal/studyCast.js';
import { loadProfileGeometry } from '../src/unreal/studyPlayer.js';
import { fitProfilePose } from '../src/unreal/profilePose.js';

test('every profile wears its own head, patch and rank in a planted hands-on-hips pose', async t => {
  t.mock.method(globalThis, 'fetch', async path => new Response(readFileSync(new URL('../public' + path, import.meta.url))));
  for (const { id } of ATHLETE_FACES) {
    const look = studyLook({ look: 'unreal', athleteFace: id, emblem: 'phoenix', belt: 'purple', stripes: 2 });
    const { geometry, blocks } = await loadProfileGeometry(look, new AbortController().signal);
    const names = blocks.map(b => b.name);
    assert.ok(names.includes('face-' + id));
    assert.ok(names.includes('patch-phoenix'));
    assert.deepEqual(names.filter(n => n.startsWith('stripe-')), ['stripe-1', 'stripe-2']);
    fitProfilePose(geometry, blocks, id);
    const { position, normal, portrait } = geometry.attributes;
    for (const attribute of [position, normal, portrait]) assert.ok(attribute.array.every(Number.isFinite), id);
    const feet = [Infinity, Infinity], hands = [0, 0];
    for (let i = 0; i < blocks[0].vertices; i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
      const side = Number(x > 0);
      feet[side] = Math.min(feet[side], y);
      if (y > 89 && y < 106 && Math.abs(x) < 22 && z > 9) hands[side]++;
    }
    assert.ok(feet.every(y => y > -3.1 && y < -2.5), id + ' feet on the mat');
    assert.ok(hands.every(count => count > 300), id + ' both hands over the hips');
    geometry.computeBoundingBox();
    assert.ok(geometry.boundingBox.max.x < 44 && geometry.boundingBox.min.x > -44, id + ' elbows in frame');
    assert.ok(geometry.boundingBox.max.y > 174, id + ' upright head');
    geometry.dispose();
  }
});
