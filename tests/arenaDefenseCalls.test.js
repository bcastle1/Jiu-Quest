import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import test from 'node:test';
import { settleExchange } from '../src/arena/exchange.js';
import { defenseCall, exchangeCall } from '../src/arena/matchCalls.js';
import { createArenaState } from '../src/arena/outcome.js';
import { playerOptions } from '../src/arena/positionActions.js';
import { playAnnouncement } from '../src/audio/matchAnnouncer.js';
import { allMoves, positionLabels } from '../src/data/curriculum.js';
import { defaultAdminSettings, loadState } from '../src/storage.js';

function resolve(position, choice, replies, difficulty, settings = defaultAdminSettings) {
  const move = id => allMoves.find(item => item.id === id);
  const selected = move(choice);
  return settleExchange({
    ...createArenaState(position), active: true, round: 1, phase: 'ordering', log: [],
    npc: { name: 'Ryu Tanaka', belt: 'white', difficulty, stripes: 0 },
    selectedMoveId: choice, order: selected.steps,
  }, {
    fighter: { name: 'Gus', matches: 0, progress: {} }, belt: 'white', settings,
    arenaMoves: [...new Set([...replies.map(move), selected])], unlockedMoves: [selected],
    draw: 0, variance: 0, timestamp: 1,
  }).result;
}

test('either athlete can stop a hip toss and land a counter in the same exchange', () => {
  const ryu = resolve('standing', 'hip-toss', ['double-leg-takedown'], 100);
  assert.deepEqual(defenseCall(ryu), {
    text: "Ryu Tanaka defends Gus's hip toss.",
    src: '/assets/arena/defenses/ryu-tanaka-vs-gus/hip-toss.mp3', following: [], useDevice: false,
  });
  assert.deepEqual(exchangeCall(ryu).following, [
    '/assets/arena/moves/ryu-tanaka/double-leg-takedown.mp3',
    '/assets/arena/positions/ryu-tanaka-vs-gus/side.mp3',
  ]);
  const gus = resolve('standing', 'double-leg-takedown', ['hip-toss'], 1);
  assert.equal(exchangeCall(gus).text, "Gus defends Ryu Tanaka's hip toss. Gus executes a double leg takedown. Gus now has Ryu Tanaka in side control.");
  assert.deepEqual(exchangeCall(gus).following, [
    '/assets/arena/defenses/ryu-tanaka/hip-toss.mp3', '/assets/arena/moves/gus/double-leg-takedown.mp3',
    '/assets/arena/positions/gus-vs-ryu-tanaka/side.mp3',
  ]);
});

test('low kicks use the correct local commentary without replaying an older kick recording', () => {
  const hit = exchangeCall(resolve('standing', 'basic-kick', ['basic-punch'], 1));
  assert.match(hit.text, /Gus executes a low kick\./);
  const counter = exchangeCall(resolve('standing', 'basic-kick', ['double-leg-takedown'], 42));
  assert.match(counter.text, /Ryu Tanaka defends Gus's low kick\./);
  assert.ok(counter.src.endsWith('/double-leg-takedown.mp3'));
  const both = exchangeCall(resolve('standing', 'basic-kick', ['basic-kick'], 42));
  assert.match(both.src, /\/positions\//);
  for (const call of [hit, counter, both]) {
    assert.equal(call.useDevice, true);
    assert.ok([call.src, ...call.following].every(src => !src.endsWith('/basic-kick.mp3')));
  }
});

test('the animated headlock escape and its defense use the new name without the numbered recording', () => {
  const escape = exchangeCall(resolve('side-bottom', 'headlock-escape-2', ['side-mount-to-full-mount'], 1));
  const defense = exchangeCall(resolve('side-bottom', 'headlock-escape-2', ['side-mount-to-full-mount'], 100));
  assert.match(escape.text, /Gus executes a headlock escape with scissors choke\./);
  assert.match(defense.text, /Ryu Tanaka defends Gus's headlock escape with scissors choke\./);
  for (const call of [escape, defense]) {
    assert.equal(call.useDevice, true);
    assert.ok([call.src, ...call.following].every(src => !src.endsWith('/headlock-escape-2.mp3')));
  }
});

test('on a defended submission the lower scorer stops the attempt and no counter plays', () => {
  const stopped = resolve('mount-bottom', 'protect-position', ['americana-armlock'], 30);
  assert.equal(stopped.actorIsPlayer, false);
  assert.equal(stopped.defense.defenderIsPlayer, true);
  assert.equal(stopped.move, null);
  assert.equal(exchangeCall(stopped).text, "Gus defends Ryu Tanaka's Americana arm lock.");
  const weak = { ...defaultAdminSettings, algorithm: { ...defaultAdminSettings.algorithm, baseTechnique: 0.1, stepAccuracy: 0.1 } };
  const blocked = resolve('back-control', 'rear-naked-choke', [], 1, weak);
  assert.equal(blocked.actorIsPlayer, true);
  assert.equal(exchangeCall(blocked).text, "Ryu Tanaka defends Gus's rear naked choke.");
  const resisted = resolve('back-control', 'rear-naked-choke', [], 100, weak);
  assert.equal(resisted.actorIsPlayer, false);
  assert.deepEqual(exchangeCall(resisted), exchangeCall(blocked));
  const finish = resolve('mount-bottom', 'protect-position', ['americana-armlock'], 32);
  assert.ok(finish.finished);
  assert.equal(exchangeCall(finish), null);
});

test('an inapplicable counter, defensive posture or absent threat is never announced as a blocked attack', () => {
  const invalid = resolve('standing', 'guillotine-defense', ['hip-toss', 'guillotine-choke'], 50);
  assert.equal(invalid.playerScore.eligible, false);
  assert.equal(exchangeCall(invalid).text, 'Ryu Tanaka executes a hip toss. Ryu Tanaka now has Gus in side control.');
  const posture = resolve('standing', 'hip-toss', ['protect-position'], 1);
  assert.equal(exchangeCall(posture).text, 'Gus executes a hip toss. Gus now has Ryu Tanaka in side control.');
  assert.equal(defenseCall(null), null);
});

test('custom names use one local call with safe recorded fallbacks', () => {
  const result = resolve('standing', 'hip-toss', ['double-leg-takedown'], 100);
  const custom = { ...result, actorName: 'Jordan Lee', otherName: 'Alex Cruz', defense: {
    ...result.defense, defenderName: 'Jordan Lee', attackerName: ' Alex   Cruz ',
  } };
  assert.deepEqual(exchangeCall(custom), {
    text: "Jordan Lee defends Alex Cruz's hip toss. Jordan Lee executes a double leg takedown. Jordan Lee now has Alex Cruz in side control.",
    src: '/assets/arena/defenses/opponent.mp3', useDevice: true,
    following: [
      '/assets/arena/defenses/fighter/hip-toss.mp3', '/assets/arena/moves/opponent/double-leg-takedown.mp3',
      '/assets/arena/positions/has/opponent.mp3', '/assets/arena/positions/side/fighter.mp3',
    ],
  });
  assert.equal(defenseCall({ ...result, defense: { ...result.defense, moveId: '../other' } }), null);
});

test('leaving or superseding a defense cancels the rest of its commentary', () => {
  const played = [];
  class Audio {
    play() { played.push(this); return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  const host = { Audio };
  const first = new Audio();
  const stop = playAnnouncement(first, { following: ['attack', 'counter'] }, assert.fail, host);
  assert.deepEqual(played, [first]);
  first.onended();
  assert.equal(played[1].src, 'attack');
  const delayed = played[1].onended;
  const next = new Audio();
  const finish = playAnnouncement(next, {}, assert.fail, host);
  delayed();
  stop();
  assert.equal(played.length, 3);
  assert.equal(played[1].paused, true);
  assert.equal(played[2], next);
  assert.equal(next.paused, undefined);
  finish();
});

test('all legal techniques that can be stopped have both halves of the defense recording', () => {
  const { fighters, npcs } = loadState();
  const names = [...fighters, ...npcs].map(person => person.name).concat('New Challenger', 'New Rival', '');
  const basics = Object.keys(positionLabels).flatMap(position =>
    playerOptions({ ...createArenaState(position), round: 2, active: true }, [], []));
  const checked = new Set();
  for (const move of [...allMoves, ...basics]) {
    if (move.category === 'defense' || move.voluntary) continue;
    for (const defenderName of names) for (const attackerName of names) for (const defenderIsPlayer of [true, false]) {
      const call = defenseCall({ outcome: 'exchange', defense: {
        defenderIsPlayer, defenderName, attackerName, moveId: move.id,
      } });
      assert.ok(call, move.id);
      assert.equal(call.useDevice, false);
      for (const path of [call.src, ...call.following]) {
        if (checked.has(path)) continue;
        assert.ok(statSync(new URL('../public' + path, import.meta.url)).size > 4000, path);
        checked.add(path);
      }
    }
  }
});
