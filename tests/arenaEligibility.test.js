import assert from 'node:assert/strict';
import test from 'node:test';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { defaultAdminSettings as settings } from '../src/storage.js';
import { scoreMove, scoreNpc } from '../src/arena/exchange.js';
import { canExecuteArenaMove, createArenaState, getPositionForSide, resolveArenaOutcome } from '../src/arena/outcome.js';
import { npcResponses, playerOptions } from '../src/arena/positionActions.js';

// Independent of move.starts so a misplaced curriculum entry fails the test.
// Each row names the actor's role, the other athlete's role and the techniques
// that can start here. Protect Your Position works in every role.
const roles = [
  ['standing', 'standing', [
    'basic-punch', 'basic-kick', 'basic-tackle', 'establish-clinch', 'double-leg-takedown',
    'guillotine-choke', 'standing-headlock-defense', 'haymaker-defense', 'guillotine-defense',
    'standing-armlock', 'hip-toss',
  ]],
  ['kneeling', 'kneeling', ['basic-punch', 'basic-tackle']],
  ['clinch', 'clinch', [
    'leg-hook-takedown', 'body-fold-takedown', 'pull-guard', 'guillotine-choke', 'guillotine-defense',
  ]],
  ['rear-clinch', 'rear-clinch-defending', ['rear-takedown']],
  ['rear-clinch-defending', 'rear-clinch', []],
  ['standing-headlock', 'standing-headlock-top', ['standing-headlock-defense']],
  ['standing-headlock-top', 'standing-headlock', []],
  ['open-guard-top', 'open-guard-bottom', ['black-leg-drag']],
  ['open-guard-bottom', 'open-guard-top', [
    'double-ankle-sweep', 'blocking-standing-punch-from-ground', 'hook-sweep',
    'purple-x-guard-sweep', 'black-berimbolo',
  ]],
  ['guard-top', 'guard-bottom', ['kimura-guard', 'brown-pressure-pass']],
  ['guard-bottom', 'guard-top', [
    'triangle-choke', 'elevator-sweep', 'straight-armlock-guard', 'kimura-guard',
    'take-back-guard-head-arm', 'purple-omoplata',
  ]],
  ['guard-side-top', 'guard-side-bottom', []],
  ['guard-side-bottom', 'guard-side-top', ['take-back-guard-final-getup']],
  ['half-guard-top', 'half-guard-bottom', ['brown-knee-cut']],
  ['half-guard-bottom', 'half-guard-top', []],
  ['side-top', 'side-bottom', ['side-mount-to-full-mount', 'kimura-guard', 'purple-darce']],
  ['side-bottom', 'side-top', ['elbow-escape-side']],
  ['mount-top', 'mount-bottom', [
    'americana-armlock', 'take-the-back-mount', 'straight-armlock-mount', 'twisting-arm-control',
    'take-back-modified-mount', 'armbar-twisting-control',
  ]],
  ['mount-bottom', 'mount-top', [
    'trap-roll-escape', 'trap-roll-punch-block', 'elbow-escape-mount',
    'elbow-escape-fish-hook', 'elbow-escape-heel-drag',
  ]],
  ['back-control', 'back-defending', ['rear-naked-choke', 'black-bow-arrow']],
  ['back-defending', 'back-control', []],
  ['turtle-top', 'turtle-bottom', ['brown-crucifix']],
  ['turtle-bottom', 'turtle-top', []],
  ['headlock', 'headlock-top', ['headlock-scissors-choke', 'headlock-escape-2']],
  ['headlock-top', 'headlock', []],
  ['scramble', 'scramble', ['purple-darce']],
];

const byId = new Map(allMoves.map(move => [move.id, move]));
const veteran = { matches: 1000, progress: Object.fromEntries(allMoves.map(move => [move.id, 50])) };
const headlockEntry = {
  id: 'headlock-entry', belt: 'blue', category: 'control', starts: ['standing'], endsIn: 'standing-headlock-top',
};
function threatFor(id, position) {
  if (id === 'guillotine-defense') return byId.get('guillotine-choke');
  if (id === 'haymaker-defense') return byId.get('basic-punch');
  if (id === 'standing-headlock-defense' && position !== 'standing-headlock') return headlockEntry;
  return null;
}

test('the Arena role matrix covers every curriculum move and position', () => {
  const ids = new Set(['protect-position', ...roles.flatMap(([, , moves]) => moves)]);
  assert.deepEqual([...ids].sort(), allMoves.map(move => move.id).sort());
  assert.deepEqual(roles.map(([position]) => position).sort(), Object.keys(positionLabels).sort());
});

for (const [position, opposite, techniques] of roles) {
  test(`Arena eligibility for both fighters in ${position}`, () => {
    const legal = new Set(['protect-position', ...techniques]);
    for (const side of ['fighter', 'opponent']) {
      const state = createArenaState(position, side);
      assert.equal(state.position, side === 'fighter' ? position : opposite);
      assert.equal(getPositionForSide(state, side), position);
      const current = { ...state, npc: { belt: 'black' }, active: true, round: 2 };
      const offered = playerOptions(current, allMoves, allMoves);
      const replies = npcResponses(current, null, allMoves);
      for (const move of allMoves) {
        const label = `${side} using ${move.id} from ${position}`;
        const valid = legal.has(move.id);
        const threat = threatFor(move.id, position);
        assert.equal(canExecuteArenaMove(move, current, side, threat), valid, label);
        assert.equal(canExecuteArenaMove(move, current, side, null), valid && !threat, label);
        // Perfect execution and full experience cannot make an impossible move work.
        const score = side === 'fighter'
          ? scoreMove({ move, current: { ...current, order: move.steps }, fighter: veteran, belt: 'black', opposingMove: threat, settings })
          : scoreNpc({ move, current, opposingMove: threat, settings, variance: 1 });
        assert.equal(score.eligible, valid, label);
        if (!valid) assert.equal(score.total, 0, label);
        if (side === 'fighter') {
          // A counter may be offered when a rival could choose the threat.
          // The current curriculum has no standing headlock entry.
          assert.equal(offered.includes(move), valid && threat !== headlockEntry, label);
        } else {
          assert.equal(replies.includes(move), valid && !threat && !move.preview, label);
          if (threat) assert.equal(npcResponses(current, threat, allMoves).includes(move), valid, label);
        }
        const changesPosition = valid && move.endsIn && !move.isSubmission && move.category !== 'strike';
        const expected = changesPosition ? createArenaState(move.endsIn, side) : state;
        assert.deepEqual(resolveArenaOutcome(current, move, side, { opposingMove: threat }), expected, label);
        if (threat) assert.deepEqual(resolveArenaOutcome(current, move, side), state, label);
      }
    }
  });
}

test('a counter is selectable only if the rival has access to the matching threat', () => {
  for (const [id, position] of [
    ['guillotine-defense', 'standing'], ['guillotine-defense', 'clinch'],
    ['haymaker-defense', 'standing'], ['standing-headlock-defense', 'standing'],
  ]) {
    const current = { ...createArenaState(position), npc: { belt: 'white' }, active: true, round: 1 };
    const counter = byId.get(id);
    const unrelated = byId.get('protect-position');
    const threat = threatFor(id, position);
    assert.deepEqual(playerOptions(current, [counter], [counter, unrelated]), []);
    assert.deepEqual(playerOptions(current, [counter], [counter, threat]).map(move => move.id),
      position === 'standing' ? [counter.id, 'arena-sit-guard'] : [counter.id]);
    assert.deepEqual(npcResponses(current, unrelated, [counter]), []);
    assert.deepEqual(npcResponses(current, threat, [counter]), [counter]);
  }
});
