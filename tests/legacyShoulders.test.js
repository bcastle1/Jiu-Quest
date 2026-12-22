import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Vector3 } from 'three';
import { fitLegacyShoulders } from '../tools/legacy_shoulders.mjs';
import { readPairedPose } from '../tools/readPairedPose.mjs';
import manifest from '../public/animations/bjj/manifest.json' with { type: 'json' };

const point = matrix => new Vector3().setFromMatrixPosition(matrix);

test('all legacy motions soften both shoulders without losing contacts between keys', () => {
  assert.equal(Object.keys(manifest.animations).length, 16);
  for (const [name, path] of Object.entries(manifest.animations)) {
    const bytes = readFileSync(new URL('../public' + path, import.meta.url));
    const original = readPairedPose(bytes);
    const fitted = readPairedPose(fitLegacyShoulders(bytes));
    assert.deepEqual(fitted.times, original.times);
    assert.deepEqual(fitted.gltf.skins, original.gltf.skins);
    const arms = ['JQ_Attacker', 'JQ_Defender'].flatMap(role => {
      const { joint } = original.actor(role);
      return ['l', 'r'].map(side => ({
        label: [name, role, side].join('/'),
        chest: joint('spine_03'), clav: joint('clavicle_' + side), arm: joint('upperarm_' + side),
        fixed: ['lowerarm_', 'hand_', 'index_03_'].map(prefix => joint(prefix + side)),
        drop: 0,
      }));
    });
    const keys = new Set(original.times);
    for (const t of original.subframeTimes) {
      const before = original.sample(t), after = fitted.sample(t);
      for (const chain of arms) {
        const { chest, clav, arm, fixed, label } = chain;
        const start = point(before[arm]), end = point(after[arm]), root = point(before[clav]);
        const up = new Vector3(0, 1, 0).transformDirection(before[chest]);
        chain.drop += start.clone().sub(end).dot(up);
        assert.ok(Math.abs(root.distanceTo(start) - root.distanceTo(end)) < .00001, label + ' clavicle length');
        if (start.y < .09 && keys.has(t)) assert.ok(start.distanceTo(end) < .00001, label + ' supported shoulder');
        for (const bone of fixed) {
          const drift = point(before[bone]).distanceTo(point(after[bone]));
          assert.ok(drift < (keys.has(t) ? .00001 : .001), label + ' contact drift at ' + t);
        }
      }
    }
    for (const { label, drop } of arms) {
      const mean = drop / original.subframeTimes.length;
      assert.ok(mean > .01 && mean < .055, label + ' average shoulder drop ' + mean);
    }
  }
});
