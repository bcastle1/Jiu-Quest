import assert from 'node:assert/strict';
import test from 'node:test';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { allMoves } from '../src/data/curriculum.js';
import { createArenaState, getArenaSnapshot, otherArenaSide } from '../src/arena/outcome.js';
import { techniqueReference } from '../src/arena/techniqueReference.js';

// The illustrated lead is the top athlete or controller. For neutral poses
// the game always draws the player on the left.
const references = [
  ['standing', 'neutral', [
    'protect-position', 'basic-punch', 'basic-kick', 'basic-tackle', 'leg-hook-takedown',
    'establish-clinch', 'body-fold-takedown', 'double-leg-takedown', 'pull-guard',
    'haymaker-defense', 'standing-armlock', 'hip-toss',
  ]],
  ['standing', 'performer', ['guillotine-choke', 'rear-takedown']],
  ['standing', 'partner', ['guillotine-defense', 'standing-headlock-defense']],
  ['mount', 'performer', [
    'americana-armlock', 'take-the-back-mount', 'straight-armlock-mount',
    'twisting-arm-control', 'armbar-twisting-control',
  ]],
  ['mount', 'partner', [
    'trap-roll-escape', 'trap-roll-punch-block', 'elbow-escape-mount',
    'elbow-escape-fish-hook', 'elbow-escape-heel-drag',
  ]],
  ['guard', 'performer', ['brown-pressure-pass', 'black-leg-drag']],
  ['guard', 'partner', [
    'triangle-choke', 'elevator-sweep', 'straight-armlock-guard', 'double-ankle-sweep',
    'kimura-guard', 'blocking-standing-punch-from-ground', 'hook-sweep', 'take-back-guard-head-arm',
    'purple-omoplata', 'purple-x-guard-sweep', 'black-berimbolo',
  ]],
  ['half-guard', 'performer', ['brown-knee-cut']],
  ['half-guard', 'partner', ['take-back-guard-final-getup']],
  ['side-control', 'performer', ['side-mount-to-full-mount', 'purple-darce']],
  ['side-control', 'partner', ['headlock-scissors-choke', 'headlock-escape-2', 'elbow-escape-side']],
  ['back-control', 'performer', ['rear-naked-choke', 'black-bow-arrow']],
  ['turtle', 'performer', ['take-back-modified-mount', 'brown-crucifix']],
];

test('every curriculum technique has a Position Lab reference with both role assignments', () => {
  const pinned = references.flatMap(([, , ids]) => ids);
  const extras = pairedStudies.filter(row => row.technique && !pinned.includes(row.slug));
  for (const { slug, technique } of extras) {
    for (const side of ['fighter', 'opponent']) {
      const start = createArenaState(technique.starts[0], side);
      assert.deepEqual(techniqueReference(slug, side, start), start);
    }
  }
  assert.deepEqual([...pinned, ...extras.map(row => row.slug)].sort(), allMoves.map(move => move.id).sort());
  for (const [key, role, ids] of references) {
    for (const slug of ids) {
      assert.deepEqual(techniqueReference(slug), techniqueReference(slug, 'fighter'));
      for (const side of ['fighter', 'opponent']) {
        const snapshot = getArenaSnapshot(techniqueReference(slug, side));
        const lead = role === 'neutral' ? 'fighter' : role === 'performer' ? side : otherArenaSide(side);
        assert.equal(snapshot.src, `/assets/arena/${key}.png`, slug);
        assert.equal(snapshot.leadSide, lead, `${slug} performed by ${side}`);
        if (role === 'neutral') assert.deepEqual([snapshot.topSide, snapshot.controlSide], [null, null]);
      }
    }
  }
});

test('Guillotine Defense places the partner in the hold and stays distinct from the choke', () => {
  for (const side of ['fighter', 'opponent']) {
    const finish = Object.freeze(createArenaState('side-top', side));
    assert.equal(techniqueReference('guillotine-defense', side, finish).controlSide, otherArenaSide(side));
    assert.equal(techniqueReference('guillotine-choke', side, 'clinch').controlSide, side);
    assert.deepEqual(finish, createArenaState('side-top', side));
  }
});

test('alternate starts and general defense keep the applicable posture without modifying match state', () => {
  for (const move of ['basic-tackle', 'protect-position']) {
    assert.equal(getArenaSnapshot(techniqueReference(move, 'opponent', 'kneeling')).key, 'kneeling');
  }
  assert.equal(getArenaSnapshot(techniqueReference('basic-punch', 'opponent', 'kneeling')).key, 'standing');
  const settled = Object.freeze({ ...createArenaState('back-defending'), round: 4 });
  for (const slug of ['protect-position', 'unknown', '__proto__', undefined]) {
    assert.deepEqual(techniqueReference(slug, 'opponent', settled), createArenaState('back-defending'));
  }
  assert.deepEqual(techniqueReference('elbow-escape-mount', 'fighter', settled), createArenaState('mount-bottom'));
  assert.deepEqual(techniqueReference('elbow-escape-mount', 'unknown', settled), createArenaState('back-defending'));
  assert.deepEqual(techniqueReference('purple-darce', 'opponent', 'scramble'), createArenaState('side-top', 'opponent'));
});
