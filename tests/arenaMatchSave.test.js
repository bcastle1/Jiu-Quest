import test from 'node:test';
import assert from 'node:assert/strict';
import { arenaSave, forgetMatch } from '../src/arena/matchSave.js';
import { matchIntroduction, presentCombat } from '../src/arena/matchText.js';
import { applyArenaSettings } from '../src/arena/liveMatch.js';
import { resumeClock, snapshotCombat } from '../src/releaseGame.js';

const fighter = { id: 'fighter', matches: 6, name: 'Private name' };
const start = {
  npc: { id: 'rival', name: 'Rival', belt: 'purple' },
  active: true, position: 'standing', round: 1, greeting: true, arenaKey: 'studio',
  arenaMode: 'traditional', publishedMode: 'easy', phase: 'selecting',
  order: [], playerExchanges: 0, npcExchanges: 0, strikesLanded: { fighter: 0, opponent: 0 },
  log: [matchIntroduction],
};
const timed = {
  ...start, phase: 'ordering', selectedMoveId: 'hip-toss', order: ['Second', 'First'],
  orderDurationMs: 20000, orderDeadline: 21000, secondsLeft: 18,
};

function device() {
  const map = new Map();
  const localStorage = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  };
  let timeOrigin = 0;
  return (now = 3199.5) => ({ localStorage, performance: { timeOrigin: ++timeOrigin, now: () => now } });
}

test('closing and reopening an ordered technique preserves the exact time, order and rules', () => {
  const tab = device();
  const first = arenaSave(tab());
  assert.equal(first.save(timed, fighter), 'saved');
  const second = arenaSave(tab());
  const { combat } = second.load(fighter);
  assert.equal(combat.greeting, false);
  assert.equal(combat.orderDeadline, null);
  assert.equal(combat.remainingMs, 17800.5);
  assert.deepEqual(combat.order, timed.order);
  const resumed = resumeClock(combat, 500);
  assert.equal(resumed.orderDeadline, 18300.5);
  assert.equal(resumed.secondsLeft, 18);
  assert.equal(resumeClock(resumed, 900), resumed);
  const rules = { defaultArenaMode: 'easy', arenaSeconds: { traditional: 12 } };
  const adjusted = applyArenaSettings(resumed, rules, resumed.npc, fighter, 500);
  assert.equal(adjusted.orderDeadline, 10300.5);
  assert.equal(adjusted.secondsLeft, 10);
  const hidden = snapshotCombat(adjusted, 1000);
  assert.equal(second.save(hidden, fighter), 'saved');
  assert.equal(arenaSave(tab()).load(fighter).combat.remainingMs, 9300.5);
});

test('leaving at the deadline cannot reset the timer or discard the final ordering edit', () => {
  const tab = device();
  const slot = arenaSave(tab(timed.orderDeadline));
  assert.equal(slot.save(timed, fighter), 'saved');
  const resumed = resumeClock(arenaSave(tab()).load(fighter).combat, 4000);
  assert.equal(resumed.orderDeadline, 4000);
  assert.equal(resumed.secondsLeft, 0);
  assert.deepEqual(resumed.order, timed.order);
});

test('guests and accounts have separate saves, tied to the right fighter and match record', () => {
  const tab = device();
  const win = tab();
  const player = arenaSave(win, 'one');
  player.save(timed, fighter);
  assert.equal(arenaSave(tab()).load(fighter), undefined);
  assert.equal(arenaSave(tab(), 'two').load(fighter), undefined);
  assert.equal(arenaSave(tab(), 'one').load({ ...fighter, id: 'another' }), undefined);
  assert.equal(arenaSave(tab(), 'one').load({ ...fighter, matches: 7 }), undefined);
  arenaSave(tab()).save(start, fighter);
  assert.equal(arenaSave(tab(), 'one').load(fighter).combat.phase, 'ordering');
  forgetMatch(win, 'one');
  assert.equal(arenaSave(tab(), 'one').load(fighter), undefined);
  assert.equal(arenaSave(tab()).load(fighter).combat.phase, 'selecting');
});

test('an active result keeps the correct position, history, streak and score without storing player names', () => {
  const tab = device();
  const win = tab();
  const slot = arenaSave(win, 'player');
  const headlineParts = [{ side: 'fighter' }, ' lands a punch'];
  const result = { finished: false, actorIsPlayer: true, animationSignal: 'punch-1', headlineParts,
    lineParts: headlineParts, actorName: fighter.name, headline: fighter.name, line: fighter.name,
    defense: { defenderIsPlayer: true, defenderName: fighter.name, moveId: 'basic-punch' } };
  const exchange = {
    ...start, result, round: 2, phase: 'result', playerExchanges: 1,
    position: 'open-guard-top', topSide: 'fighter', arenaStreak: { moveId: 'basic-punch', count: 3 },
    opponentStreak: { moveId: 'basic-kick', count: 2 }, log: [headlineParts, matchIntroduction],
  };
  assert.equal(slot.save(exchange, fighter), 'saved');
  assert.ok(!win.localStorage.getItem(slot.key).includes(fighter.name));
  const restored = arenaSave(tab(), 'player').load(fighter).combat;
  assert.equal(restored.position, exchange.position);
  assert.equal(restored.playerExchanges, 1);
  assert.deepEqual(restored.arenaStreak, exchange.arenaStreak);
  assert.deepEqual(restored.opponentStreak, exchange.opponentStreak);
  const display = presentCombat(restored, 'Renamed');
  assert.equal(display.log[0], 'Renamed lands a punch');
  assert.equal(display.result.headline, display.log[0]);
  assert.equal(display.result.defense.defenderName, 'Renamed');
});

test('a delayed save, pagehide or finish from the previous tab cannot overwrite a takeover', () => {
  const tab = device();
  const first = arenaSave(tab());
  first.save(start, fighter);
  const second = arenaSave(tab());
  second.save(second.load(fighter).combat, fighter);
  assert.equal(first.save(timed, fighter), 'moved');
  assert.equal(first.save(timed, fighter), 'moved');
  first.save({ active: false }, fighter);
  assert.equal(arenaSave(tab()).load(fighter).combat.phase, 'selecting');
  assert.equal(second.save(timed, fighter), 'saved');
  assert.equal(second.save({ active: false, phase: 'finished' }, fighter), 'idle');
  assert.equal(arenaSave(tab()).load(fighter), undefined);
});

test('corrupt or inaccessible storage cannot mint a result or crash the game', () => {
  const win = device()();
  const slot = arenaSave(win);
  win.localStorage.setItem(slot.key, '{');
  assert.equal(slot.load(fighter), undefined);
  for (const patch of [{ phase: 'finished' }, { order: [null] }, { remainingMs: 21000 },
    { arenaStreak: { count: -3 } }, { position: 'broken' }, { log: [null] }, { playerExchanges: 5 }]) {
    win.localStorage.setItem(slot.key, JSON.stringify({ fighterId: fighter.id, matches: fighter.matches,
      combat: { ...snapshotCombat(timed, 2000), ...patch } }));
    assert.equal(slot.load(fighter), undefined);
  }
  win.localStorage.setItem = () => { throw new Error('full'); };
  assert.equal(slot.save(start, fighter), 'error');
  win.localStorage.getItem = () => { throw new Error('blocked'); };
  assert.equal(slot.load(fighter), undefined);
});
