import assert from 'node:assert/strict';
import test from 'node:test';
import { playerHandler } from '../settings-service/players.js';
import { publicStanding } from '../settings-service/leaderboard.js';
import { gusAppearance, savedAthleteAppearance } from '../src/athleteAppearance.js';
import { resolveRound, tournamentRules } from '../settings-service/tournament.js';
import { allMoves } from '../src/data/curriculum.js';
import { createArenaState } from '../src/arena/outcome.js';
import { defaultLeaderboardWeights, tournamentPoints } from '../src/leaderboardWeights.js';
import { formatWinRate } from '../src/matchRecord.js';

const id = '00000000-0000-4000-8000-000000000001';
const seat = '00000000-0000-4000-8000-000000000002';
const availability = Object.fromEntries(allMoves.map(move => [move.id, { arena: true }]));
const fighter = {
  id: 'private-key', privateName: 'Hidden', progress: Object.fromEntries(allMoves.map(move => [move.id, 50])),
  watchedTechniques: allMoves.map(move => move.id), matches: 20,
};
const players = ['One', 'Two'].map(character => ({ fighter, character, username: null }));
const starterPortrait = savedAthleteAppearance(gusAppearance);
const attempt = (moveId, elapsedMs = 5000) => ({
  moveId, elapsedMs, order: allMoves.find(move => move.id === moveId)?.steps.map((_, i) => i) ?? [],
});
function match(a, b, extra = {}) {
  return { id, side: 0, players, seconds: 30, round: 1, startsAt: 0, deadline: 30000,
    moves: [a, b], state: {}, rules: tournamentRules({ availability }), finished: false, ...extra };
}

function api(handler, snapshot = { availability }) {
  const app = playerHandler({
    env: { PLAYER_ACCOUNTS_ENABLED: 'true', SUPABASE_URL: 'https://local.supabase.co', SUPABASE_SECRET_KEY: 'fixture' },
    readSettings: async () => ({ snapshot }),
    request: async (url, init) => {
      const { action, payload } = JSON.parse(init.body);
      return Response.json(action === 'rate' ? {} : await handler(action, payload));
    },
  });
  return (input = {}, loggedIn = true) => {
    const headers = { origin: 'https://jiuquest.com', 'content-type': 'application/json',
      ...(loggedIn && { authorization: 'Bearer ' + 'a'.repeat(64) }) };
    return app({ method: 'POST', headers, body: { action: 'tournament', operation: 'status', ...input } }, {
      setHeader() {}, status(status) { return { json: body => ({ status, body }) }; },
    });
  };
}

const status = (game, now = 6000) => ({ now, match: game, seat, lobby: [
  { seat, status: 'playing', player: players[0] },
  { seat: id, status: 'playing', player: { ...players[1], username: 'hidden@example.invalid' } },
] });

test('Tournament requires a game session and accepts only the player actions', async () => {
  const send = api(() => assert.fail('unexpected RPC'));
  assert.equal((await send({}, false)).status, 401);
  for (const operation of ['resolve', 'invalid', 'join', 'submit', 'enter', 'dismiss']) {
    assert.equal((await send({ operation })).status, 400);
  }
});

test('lobby records before joining show only the registered fighter’s Tournament wins and losses', async () => {
  const card = { ...players[0], wins: 12, losses: 4, penalties: 3, userId: 'private-id',
    fighter: { ...fighter, wins: 75, losses: 45 } };
  const data = { now: 250, seat: null, match: null, lobby: [
    { seat, status: 'open', player: card },
    { seat: id, status: 'waiting', player: { ...players[1], wins: 0, losses: 0 } },
  ] };
  const send = api(() => data);
  const before = await send({ wins: 999, losses: 999 });
  assert.deepEqual(before.body.lobby, [
    { seat, name: null, character: 'One', status: 'open', wins: 12, losses: 4, portrait: starterPortrait },
    { seat: id, name: null, character: 'Two', status: 'waiting', wins: 0, losses: 0, portrait: starterPortrait },
  ]);
  assert.deepEqual(before.body.lobby.map(formatWinRate), ['75%', '—']);
  data.seat = id;
  data.lobby[0].status = 'playing';
  card.losses++;
  const next = await send();
  assert.deepEqual(next.body.lobby[0], { ...before.body.lobby[0], status: 'playing', losses: 5 });
  assert.equal(formatWinRate(next.body.lobby[0]), '70.6%');
  assert.equal(next.body.lobby[1].fighterId, fighter.id);
  for (const invalid of [undefined, null, '7', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    card.wins = invalid;
    const row = (await send()).body.lobby[0];
    assert.ok(!('wins' in row) && !('losses' in row));
  }
});

test('lobby portraits use the registered fighter’s public leaderboard appearance for every viewer', async () => {
  const native = savedAthleteAppearance({ athleteFace: 'tuya' });
  const custom = savedAthleteAppearance({ ...gusAppearance, athleteHairColor: 'blond' });
  const card = { ...players[0], portrait: { ...native, email: 'private@example.invalid',
    url: 'https://example.invalid/private', id: fighter.id, progress: fighter.progress } };
  const data = { now: 250, seat: null, match: null, lobby: [
    { seat, status: 'open', player: card },
    { seat: id, status: 'waiting', player: { ...players[1], portrait: custom } },
  ] };
  const send = api(() => data);
  const before = await send({ portrait: custom });
  assert.deepEqual(before.body.lobby.map(row => row.portrait), [native, custom]);
  for (const row of before.body.lobby) {
    const player = data.lobby.find(item => item.seat === row.seat).player;
    assert.deepEqual(row.portrait, publicStanding(player, defaultLeaderboardWeights).portrait);
  }
  assert.doesNotMatch(JSON.stringify(before.body), /example\.invalid|private-key|progress/);
  data.seat = id;
  data.lobby[0].status = 'playing';
  card.portrait = { ...custom, athleteFace: 'https://example.invalid/image', athleteSkinTone: { id: 'private-key' } };
  const after = await send();
  assert.deepEqual(after.body.lobby[0].portrait, publicStanding(card, defaultLeaderboardWeights).portrait);
  assert.doesNotMatch(JSON.stringify(after.body.lobby[0]), /example\.invalid|private-key/);
  assert.deepEqual(after.body.lobby[1].portrait, custom);
});

test('before entry the lobby shares belt, stripes and full skill points using published weights', async () => {
  const weights = { ...defaultLeaderboardWeights, win: 7, lossRival: 2, rep: 3 };
  const zero = Object.fromEntries(Object.keys(weights).map(key => [key, 0]));
  const stats = { ...zero, rank: 12, belt: 1, stripe: 3, match: 6, win: 4, rep: 175, learned: 7,
    profile: { privateName: 'Hidden' }, fighterId: 'private-key', tournament: 800 };
  const card = { ...players[0], stats, wins: 2, losses: 3, penalties: 2 };
  const other = { ...players[1], stats: { ...zero, rank: 2 }, wins: 0, losses: 0, penalties: 0 };
  const data = { now: 250, seat: null, match: null, lobby: [
    { seat, status: 'open', player: card },
    { seat: id, status: 'waiting', player: other },
  ] };
  const send = api(() => data, { availability, leaderboardWeights: weights });
  const before = await send({ score: 999999, belt: 'black', penalties: 0, stats: zero });
  const base = 500 + 300 + 6 * 20 + 4 * 7 + 175 * 3 + 7 * 15;
  const { win, loss } = tournamentPoints(weights);
  assert.deepEqual(before.body.lobby, [
    { seat, name: null, character: 'One', status: 'open', wins: 2, losses: 3,
      belt: 'purple', stripes: 2, score: base + 2 * win - loss, portrait: starterPortrait },
    { seat: id, name: null, character: 'Two', status: 'waiting', wins: 0, losses: 0,
      belt: 'white', stripes: 2, score: 0, portrait: starterPortrait },
  ]);
  other.losses = other.penalties = 1;
  card.wins++;
  const after = await send();
  assert.equal(after.body.lobby[0].score, before.body.lobby[0].score + win);
  assert.equal(after.body.lobby[1].score, -loss);
  for (const invalid of [{ rank: 25 }, { rank: -1 }, { match: '6' }, { rep: 1.2 }]) {
    card.stats = { ...stats, ...invalid };
    const row = (await send()).body.lobby[0];
    assert.ok(!('score' in row) && !('belt' in row) && !('stats' in row));
    assert.equal(row.wins, 3);
  }
});

test('only the penalized participant loses the exact value of a regular Tournament loss', async () => {
  for (const loss of [23, 33]) {
    const game = match(null, null, { finished: true, winner: 1, reason: 'completed' });
    game.rules.points.loss = loss;
    const actions = [];
    const send = api((operation, fields) => {
      actions.push({ operation, fields });
      return status(game);
    });
    assert.equal((await send()).body.match.earned, loss);
    for (const reason of ['forfeit', 'abandoned']) {
      Object.assign(game, { reason, penalized: true, disconnected: reason === 'abandoned' });
      const reply = await send({ operation: 'leave', matchId: id, penalized: false, earned: 100 });
      assert.equal(reply.body.match.earned, -loss);
      assert.equal(reply.body.match.disconnected, reason === 'abandoned');
      assert.deepEqual(Object.keys(actions.at(-1).fields).sort(), ['hash', 'matchId']);
      game.penalized = false;
      assert.equal((await send({ penalized: true })).body.match.earned, 0);
    }
    Object.assign(game, { reason: 'draw', winner: null });
    assert.equal((await send()).body.match.earned, 0);
  }
});

test('the remaining player earns the full pinned win on forfeit or confirmed disconnect', async () => {
  for (const winner of [0, 1]) {
    for (const reason of ['forfeit', 'abandoned']) {
      const points = winner === 0 ? { win: 118, loss: 33 } : { win: 108, loss: 23 };
      const game = match(null, null, { finished: true, reason, winner, side: winner,
        disconnected: reason === 'abandoned', penalized: false });
      game.rules.points = points;
      const send = api(() => status(game));
      // Previously settled forfeits named a winner but gave no credit.
      assert.equal((await send({ state: { exitWin: true }, earned: points.win })).body.match.earned, 0);
      game.state.exitWin = true;
      const { body } = await send();
      assert.equal(body.match.earned, points.win);
      assert.equal(body.match.win, true);
      assert.equal('state' in body.match, false);
      assert.equal((await send()).body.match.earned, points.win);
      Object.assign(game, { side: 1 - winner, penalized: true });
      assert.equal((await send()).body.match.earned, -points.loss);
      Object.assign(game, { winner: null, reason: 'abandoned', disconnected: true });
      assert.equal((await send()).body.match.earned, -points.loss);
      Object.assign(game, { penalized: false, disconnected: false });
      assert.equal((await send()).body.match.earned, 0);
    }
  }
});

test('an expired exchange clock cannot resolve or accept moves during the reconnect window', async () => {
  const game = match(null, attempt('hip-toss'), { paused: true, disconnectAt: 120000 });
  const calls = [];
  const send = api(operation => {
    calls.push(operation);
    return status(game, 90000);
  });
  const { body } = await send();
  assert.equal(body.match.paused, true);
  assert.equal(body.match.disconnectAt, 120000);
  assert.equal(body.match.opponentSubmitted, true);
  assert.equal(body.match.earned, 0);
  assert.equal((await send({ operation: 'submit', matchId: id, round: 1, ...attempt('basic-punch') })).status, 409);
  assert.deepEqual(calls, ['status', 'status']);
});

test('join pins server timer and scoring while discarding client-provided rules and awards', async () => {
  for (const tournamentSeconds of [undefined, 0, 120, 12]) {
    let joined;
    const send = api((op, payload) => {
      joined = payload;
      return status(null);
    }, { availability, tournamentSeconds });
    const response = await send({ operation: 'join', seat, winner: 1, rules: {}, seconds: 99, hash: 'forged' });
    assert.equal(response.status, 200);
    assert.equal(joined.seconds, tournamentSeconds || 30);
    assert.deepEqual(joined.rules.points, tournamentPoints());
    assert.notEqual(joined.hash, 'forged');
    assert.ok(!('winner' in joined));
  }
});

test('ready flags never reveal a live choice, hidden identity or opponent progress', async () => {
  const game = match(null, attempt('hip-toss'));
  const { body } = await api(() => status(game))();
  assert.equal(body.match.opponentSubmitted, true);
  assert.equal(body.match.submitted, false);
  assert.equal(body.match.opponent.name, 'Two');
  assert.ok(!('moves' in body.match) && !('rules' in body.match));
  assert.doesNotMatch(JSON.stringify([body.lobby[1], body.match.opponent]), /private-key|Hidden|progress|@|watchedTechniques/);
  assert.deepEqual(body.match.points, tournamentPoints());
});

test('a move must be legal, unlocked and submit an exact permutation in the current round', async () => {
  const game = match(null, null);
  game.players = [{ ...players[0], fighter: { ...fighter, watchedTechniques: [] } }, players[1]];
  const calls = [];
  const send = api((op, payload) => {
    if (op === 'submit') calls.push(payload);
    return status(game);
  });
  const base = { operation: 'submit', matchId: id, round: 1, moveId: 'basic-punch', order: [0,1] };
  for (const change of [{ moveId: 'hip-toss', order: [0,1,2,3,4] }, { moveId: 'arena-pass', order: [] },
    { order: [0, 0] }, { order: [2, 1] }, { order: ['0', 1] }, { order: [] }]) {
    assert.equal((await send({ ...base, ...change })).status, 400);
  }
  assert.equal((await send({ ...base, round: 2 })).status, 409);
  assert.equal((await send({ ...base, elapsedMs: 0, winner: 0 })).status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ['hash','matchId','moveId','order','round']);
});

test('both sides receive the same exchange with opposing roles, then a submission ends play', async () => {
  const game = match(attempt('hip-toss'), attempt('basic-punch'));
  const first = resolveRound(game);
  assert.equal(first.state.arena.position, 'side-top');
  assert.equal(first.winner, null);
  const next = match(null, null, { ...first, round: 2, startsAt: 12000, deadline: 42000 });
  const responses = await Promise.all([0,1].map(side => api(() => status({ ...next, side }))()));
  const [a,b] = responses.map(response => response.body.match);
  assert.equal(a.position, 'side-top');
  assert.equal(b.position, 'side-bottom');
  assert.equal(b.result.end.position, b.position);
  assert.equal(a.result.yourRate, b.result.opponentRate);
  assert.equal(a.yourScore, b.opponentScore);
  assert.equal(a.result.takedownBonus, 50);
  assert.equal(b.takedownVsStrikePercent, 50);
  assert.equal(a.defenseScore, b.defenseScore);
  const final = resolveRound({ ...next, moves: [attempt('purple-darce'), attempt('protect-position')] });
  assert.equal(final.winner, 0);
  const reverse = resolveRound(match(attempt('basic-punch'), attempt('hip-toss')));
  assert.equal(reverse.state.arena.position, 'side-bottom');
});

test('a successful animated scissors choke ends the round and awards the match to either side', () => {
  for (const start of ['headlock', 'side-bottom']) for (const side of [0, 1]) {
    const arena = createArenaState(start, side === 0 ? 'fighter' : 'opponent');
    const moves = [attempt('protect-position'), attempt('protect-position')];
    moves[side] = attempt('headlock-escape-2', 1000);
    const finish = resolveRound(match(...moves, { round: 2, state: { arena } }));
    assert.equal(finish.result.moveId, 'headlock-escape-2');
    assert.equal(finish.winner, side);
    assert.equal(finish.state.arena.position, arena.position);
  }
});

test('the server compares speed, counter eligibility, repeat limits, knockdowns and draws', () => {
  const punch = attempt('basic-punch');
  const fast = attempt('basic-punch', 50);
  assert.equal(resolveRound(match(fast, punch)).result.winner, 0);
  assert.equal(resolveRound(match(attempt('haymaker-defense'), null)).result.winner, null);
  assert.equal(resolveRound(match(fast, punch, { state: { streaks: [{ moveId: fast.moveId, count: 3 }, null] } })).result.winner, 1);
  const knockdown = resolveRound(match(punch, fast, { state: { strikes: [0,2] } }));
  assert.equal(knockdown.result.knockdown, true);
  assert.deepEqual(knockdown.state.arena, createArenaState('open-guard-bottom'));
  assert.equal(resolveRound(match(punch, punch, { round: 10 })).draw, true);
  assert.equal(resolveRound(match(punch, punch, { round: 10, state: { scores: [3,4] } })).winner, 1);
});

test('Tournament applies the pinned strike bonus before speed points and scales only Defend Position', async () => {
  const rookies = players.map(player => ({ ...player, fighter: { progress: {}, matches: 0 } }));
  const { outcome } = tournamentRules({ availability });
  function play(a, b, takedownVsStrikePercent, defendPositionPercent) {
    const algorithm = { ...outcome.algorithm, takedownVsStrikePercent, defendPositionPercent };
    const rules = tournamentRules({ availability, outcome: { ...outcome, algorithm } });
    return resolveRound(match(attempt(a, 15000), attempt(b, 15000), { players: rookies, rules })).result;
  }
  // These timed moves earn six speed points. The matchup multiplies only the earlier score.
  assert.deepEqual(play('basic-tackle', 'basic-kick', 25, 80).rates, [69, 59]);
  assert.deepEqual(play('basic-punch', 'basic-tackle', 0, 80).rates, [59, 57]);
  assert.deepEqual(play('arena-defend', 'basic-kick', 100, 80).rates, [46, 59]);
  assert.deepEqual(play('basic-punch', 'arena-defend', 0, 200).rates, [59, 100]);
  const algorithm = { ...outcome.algorithm, takedownVsStrikePercent: 25, defendPositionPercent: 80 };
  const rules = tournamentRules({ availability, outcome: { ...outcome, algorithm } });
  const game = match(null, null, { players: rookies, rules, round: 2, result: play('basic-tackle', 'basic-kick', 25, 80) });
  const { body } = await api(() => status(game))();
  assert.equal(body.match.defenseScore, 46);
  assert.equal(body.match.takedownVsStrikePercent, 25);
  assert.equal(body.match.result.takedownBonus, 25);
});

test('Defend Position is immediate for either player and preserves both roles and strike counts', async () => {
  for (const side of [0, 1]) {
    const state = { arena: createArenaState('mount-bottom'), strikes: [2, 1] };
    const game = match(null, null, { side, round: 2, state });
    const send = api(() => status(game));
    const { options } = (await send()).body.match;
    assert.equal(options.find(move => move.id === 'arena-defend')?.type, 'position');
    const submit = { operation: 'submit', matchId: id, round: 2, moveId: 'arena-defend' };
    assert.equal((await send({ ...submit, order: [0] })).status, 400);
    assert.equal((await send({ ...submit, order: [] })).status, 200);
    game.moves[side] = attempt('arena-defend');
    const held = resolveRound(game);
    assert.equal(held.result.winner, side);
    assert.equal(held.result.moveId, 'arena-defend');
    assert.deepEqual(held.state.arena, state.arena);
    assert.deepEqual(held.state.strikes, state.strikes);
    assert.equal(held.winner, null);
  }
});

test('three mutual defenses tie, the fourth concedes to a different move, and switching resets the streak', async () => {
  const defend = attempt('arena-defend');
  let state = {};
  for (let round = 1; round <= 3; round++) {
    const held = resolveRound(match(defend, defend, { round, state }));
    assert.equal(held.result.winner, null);
    assert.equal(held.result.defenseLimit, false);
    assert.deepEqual(held.state.scores, [0, 0]);
    assert.deepEqual(held.state.streaks.map(streak => streak.count), [round, round]);
    state = held.state;
  }
  const both = resolveRound(match(defend, defend, { round: 4, state }));
  assert.equal(both.result.winner, null);
  assert.equal(both.result.defenseLimit, true);
  assert.deepEqual(both.state.scores, [0, 0]);
  for (const side of [0, 1]) {
    const moves = [defend, defend];
    moves[side] = attempt('hip-toss');
    const fourth = resolveRound(match(...moves, { round: 4, state }));
    assert.equal(fourth.result.winner, side);
    assert.equal(fourth.result.moveId, 'hip-toss');
    assert.equal(fourth.state.arena.position, side === 0 ? 'side-top' : 'side-bottom');
    assert.equal(fourth.winner, null);
    const next = match(null, null, { ...fourth, round: 5, side: 1 - side });
    const { body } = await api(() => status(next))();
    assert.equal(body.match.result.defenseLimit, true);
    assert.equal(body.match.result.win, false);
    assert.equal(body.match.result.yourRate, 0);
    const fifth = resolveRound({ ...next, moves: [defend, defend] });
    assert.equal(fifth.result.winner, side);
    assert.equal(fifth.state.streaks[side].count, 1);
    assert.deepEqual(fifth.state.arena, fourth.state.arena);
  }
});

test('a fourth defense loses even if the other side misses or cannot execute its move', () => {
  for (const side of [0, 1]) {
    const streaks = [null, null];
    streaks[side] = { moveId: 'arena-defend', count: 3 };
    for (const reply of [null, attempt('haymaker-defense'), attempt('arena-break-guard')]) {
      const arena = reply?.moveId === 'arena-break-guard'
        ? createArenaState(side === 0 ? 'guard-bottom' : 'guard-top') : createArenaState();
      const moves = [reply, reply];
      moves[side] = attempt('arena-defend');
      const fourth = resolveRound(match(...moves, { round: 4, state: { arena, streaks } }));
      assert.equal(fourth.result.winner, 1 - side);
      assert.equal(fourth.state.scores[1 - side], 1);
      assert.equal(fourth.winner, null);
      if (!fourth.result.moveId) assert.deepEqual(fourth.state.arena, arena);
      else assert.equal(fourth.result.moveId, 'arena-break-guard');
    }
  }
});

test('one timeout can be recovered and two consecutive misses stop a match without awards', async () => {
  const game = match(attempt('basic-punch'), null);
  const resolved = [];
  const send = api((op, payload) => {
    if (op === 'resolve') {
      resolved.push(payload);
      return { error: 'conflict' };
    }
    return status(game, 30000);
  });
  assert.equal((await send()).status, 200);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].void, false);
  const next = resolveRound({ ...game, round: 2, state: resolved[0].state });
  assert.equal(next.void, true);
  assert.equal(next.draw, true);
});
