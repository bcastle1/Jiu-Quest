import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import test from 'node:test';
import { exchangeCall, positionCall } from '../src/arena/matchCalls.js';
import { createArenaState } from '../src/arena/outcome.js';
import { positionLabels } from '../src/data/curriculum.js';
import { loadState } from '../src/storage.js';

function settled(position, actorIsPlayer = true, player = 'Gus', rival = 'Ryu Tanaka') {
  return {
    outcome: 'exchange', actorIsPlayer,
    actorName: actorIsPlayer ? player : rival, otherName: actorIsPlayer ? rival : player,
    move: { id: 'protect-position' }, end: createArenaState(position),
  };
}

test('the settled roles name the holder even when the successful athlete is inside guard', () => {
  for (const actor of [true, false]) {
    const line = position => positionCall(settled(position, actor)).text;
    assert.equal(line('side-top'), 'Gus now has Ryu Tanaka in side control.');
    assert.equal(line('side-bottom'), 'Ryu Tanaka now has Gus in side control.');
    assert.equal(line('mount-top'), 'Gus now has Ryu Tanaka in full mount.');
    assert.equal(line('mount-bottom'), 'Ryu Tanaka now has Gus in full mount.');
    assert.equal(line('guard-top'), 'Ryu Tanaka now has Gus in guard.');
    assert.equal(line('guard-bottom'), 'Gus now has Ryu Tanaka in guard.');
    assert.equal(line('open-guard-bottom'), 'Gus now has Ryu Tanaka in open guard.');
    assert.equal(line('half-guard-top'), 'Ryu Tanaka now has Gus in half guard.');
    assert.equal(line('guard-side-bottom'), 'Gus now has Ryu Tanaka set up for a back take.');
    assert.equal(line('back-defending'), "Ryu Tanaka now has Gus's back.");
    assert.equal(line('back-control'), "Gus now has Ryu Tanaka's back.");
    assert.equal(line('rear-clinch-defending'), 'Ryu Tanaka now has Gus in a rear clinch.');
    assert.equal(line('standing-headlock'), 'Ryu Tanaka now has Gus in a standing headlock.');
    assert.equal(line('turtle-top'), 'Gus now has Ryu Tanaka in the turtle position.');
  }
});

test('shared positions name both athletes without assigning control', () => {
  const line = position => positionCall(settled(position, false)).text;
  assert.equal(line('standing'), 'Ryu Tanaka and Gus are standing.');
  assert.equal(line('kneeling'), 'Ryu Tanaka and Gus are on their knees.');
  assert.equal(line('clinch'), 'Ryu Tanaka and Gus are in the clinch.');
  assert.equal(line('scramble'), 'Ryu Tanaka and Gus are in a scramble.');
});

test('a successful move calls the actual end position once even if unchanged, without needing a film', () => {
  const turn = { ...settled('guard-bottom'), animationSucceeded: false, move: { id: 'arena-recover' } };
  assert.equal(exchangeCall(turn).text, 'Gus recovers guard. Gus now has Ryu Tanaka in guard.');
  const strike = { ...settled('mount-bottom'), move: { id: 'basic-punch', endsIn: 'standing' } };
  assert.equal(exchangeCall(strike).text, 'Gus executes a straight punch. Ryu Tanaka now has Gus in full mount.');
  for (const change of [{ finished: true }, { outcome: 'submission' }, { move: null },
    { move: { isSubmission: true } }, { end: null }, { end: { position: '../unknown' } }]) {
    assert.equal(positionCall({ ...turn, ...change }), null);
  }
});

test('typed names use local speech and fall back to the actual holder and partner roles', () => {
  const custom = settled('guard-top', true, ' Alex   Cruz ', 'Jordan Lee');
  assert.deepEqual(positionCall(custom), {
    text: 'Jordan Lee now has Alex Cruz in guard.',
    src: '/assets/arena/positions/has/opponent.mp3',
    following: ['/assets/arena/positions/guard/fighter.mp3'], useDevice: true,
  });
  assert.deepEqual(positionCall(settled('side-top', false, 'Gus', 'Alex Cruz')), {
    text: 'Gus now has Alex Cruz in side control.',
    src: '/assets/arena/positions/has/gus.mp3',
    following: ['/assets/arena/positions/side/opponent.mp3'], useDevice: true,
  });
});

test('every Arena position has recorded calls for both sides and all built-in names', () => {
  const { fighters, npcs } = loadState();
  const names = [...fighters, ...npcs].map(person => person.name).concat('New Challenger', 'New Rival', '');
  const recordings = new Set();
  for (const position of Object.keys(positionLabels)) {
    for (const name of names) {
      for (const actor of [true, false]) {
        const call = positionCall(settled(position, actor, name, name));
        assert.ok(call && !call.useDevice, position + ' ' + name);
        for (const path of [call.src, ...call.following]) recordings.add(path);
      }
    }
  }
  for (const side of ['side-top', 'side-bottom']) recordings.add(positionCall(settled(side)).src);
  for (const path of recordings) {
    assert.ok(statSync(new URL('../public' + path, import.meta.url)).size > 2500, path);
  }
});
