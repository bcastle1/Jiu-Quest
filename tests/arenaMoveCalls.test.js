import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import test from 'node:test';
import { moveCall, victoryCall } from '../src/arena/matchCalls.js';
import { createArenaState } from '../src/arena/outcome.js';
import { playerOptions } from '../src/arena/positionActions.js';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { loadState } from '../src/storage.js';

const exchange = (actorName, actorIsPlayer, id) => ({
  outcome: 'exchange', actorIsPlayer, actorName, move: { id },
});

test('the successful fighter and technique determine the line, regardless of side or selection', () => {
  for (const side of [true, false]) {
    assert.deepEqual(moveCall(exchange('Gus', side, 'hip-toss')), {
      text: 'Gus executes a hip toss.', src: '/assets/arena/moves/gus/hip-toss.mp3', useDevice: false,
    });
    assert.deepEqual(moveCall({ ...exchange('  Ryu  Tanaka ', side, 'elevator-sweep'), fighterMoveId: 'arena-pass' }), {
      text: 'Ryu Tanaka executes an elevator sweep.', src: '/assets/arena/moves/ryu-tanaka/elevator-sweep.mp3', useDevice: false,
    });
  }
  assert.equal(moveCall(null), null);
  assert.equal(moveCall(exchange('Gus', true, '../unknown')), null);
  assert.equal(moveCall(exchange('Gus', undefined, 'hip-toss')), null);
  assert.equal(moveCall({ ...exchange('Gus', true, 'hip-toss'), finished: true }), null);
});

test('custom names stay local with a fighter or opponent recording as fallback', () => {
  for (const side of [true, false]) {
    const role = side ? 'fighter' : 'opponent';
    const src = '/assets/arena/moves/' + role + '/hip-toss.mp3';
    assert.deepEqual(moveCall(exchange(' Alex   Cruz ', side, 'hip-toss')), {
      text: 'Alex Cruz executes a hip toss.', src, useDevice: true,
    });
    assert.deepEqual(moveCall(exchange('', side, 'hip-toss')), {
      text: 'Your ' + role + ' executes a hip toss.', src, useDevice: false,
    });
  }
});

test('every lesson and positional action has a recording for every name and fallback role', () => {
  const { fighters, npcs } = loadState();
  const names = [...fighters, ...npcs].map(person => person.name).concat('New Challenger', 'New Rival', '');
  const basics = Object.keys(positionLabels).flatMap(position =>
    playerOptions({ ...createArenaState(position), round: 2, active: true }, [], []));
  const moves = new Map([...allMoves, ...basics].map(move => [move.id, move]));
  assert.ok(moves.has('arena-collar-choke'));
  const recordings = new Set();
  for (const move of moves.values()) {
    for (const name of names) {
      for (const side of ['fighter', 'opponent']) {
        let call = moveCall({ ...exchange(name, side === 'fighter', move.id), move });
        if (move.isSubmission) {
          assert.equal(call, null, 'A submission is called only by the victory announcer');
          call = victoryCall({ name, side, moveId: move.id, technique: move.name });
        }
        assert.ok(call, move.id);
        assert.equal(call.useDevice, false, name + ' ' + move.id);
        if (!recordings.has(call.src)) {
          assert.ok(statSync(new URL('../public' + call.src, import.meta.url)).size > 4000, call.src);
          recordings.add(call.src);
        }
      }
    }
  }
  assert.equal(recordings.size, (names.length + 1) * moves.size);
});
