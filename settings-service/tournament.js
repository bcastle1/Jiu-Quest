import { randomInt } from 'node:crypto';
import { allMoves } from '../src/data/curriculum.js';
import { createArenaState, getPositionForSide, resolveArenaOutcome } from '../src/arena/outcome.js';
import { defendPositionScore, defenseDecision, scoreMove, tieWinner } from '../src/arena/exchange.js';
import { nextArenaStreak } from '../src/arena/attempts.js';
import { playerOptions } from '../src/arena/positionActions.js';
import { isMoveUnlocked } from '../src/arena/unlocks.js';
import { configuredArenaMoves, isMoveVisible } from '../src/moveAvailability.js';
import { defaultAdminSettings, matchupDefaults } from '../src/platformSettings.js';
import { storedTournamentSeconds } from '../src/arenaModes.js';
import { tournamentPoints, storedLeaderboardWeights } from '../src/leaderboardWeights.js';
import { getBeltStatus, migrateEarnedBelt } from '../src/beltProgress.js';
import { savedAthleteAppearance } from '../src/athleteAppearance.js';
import { createNameFilter, storedBlockedWords } from '../src/nameModeration.js';
import { usernamePattern } from '../src/playerUsername.js';
import { lobbySkill, publicPortrait, uniform } from './leaderboard.js';

const sides = [0, 1];
const actor = side => side === 0 ? 'fighter' : 'opponent';
const view = (arena, side) => createArenaState(getPositionForSide(arena, actor(side)));
const rank = fighter => getBeltStatus({ ...fighter, earnedBelt: migrateEarnedBelt(fighter) });

// Freeze the published game settings at the instant the second player joins.
export function tournamentRules(snapshot) {
  const { availability, arenaStarts, arenaEnds, arenaEndsByStart, outcome } = snapshot;
  const { algorithm, categoryWeights } = outcome ?? defaultAdminSettings;
  return { availability, arenaStarts, arenaEnds, arenaEndsByStart, outcome: { algorithm, categoryWeights },
    points: tournamentPoints(storedLeaderboardWeights(snapshot)) };
}

function choices(game, side) {
  const { rules, players, state, round } = game;
  const { fighter } = players[side];
  const moves = configuredArenaMoves(allMoves.filter(move => isMoveVisible(rules.availability, move, 'arena')),
    rules.arenaStarts, rules.arenaEnds, rules.arenaEndsByStart);
  const unlocked = moves.filter(move => isMoveUnlocked(fighter, move));
  const current = { ...view(state.arena, side), active: true, round, npc: rank(players[1 - side].fighter) };
  // A new account can still grapple if the published catalog has no starter moves.
  const options = playerOptions(current, unlocked, moves);
  return options.length ? options : playerOptions({ ...current, round: 2 }, unlocked, moves);
}

function validChoice(game, { moveId, order }) {
  const move = choices(game, game.side).find(option => option.id === moveId);
  const size = move?.steps?.length ?? 0;
  return move && order.length === size && new Set(order).size === size
    && order.every(index => Number.isInteger(index) && index >= 0 && index < size);
}

function pickWinner(moves, scores, rates) {
  const fixed = moves.findIndex((move, side) => move?.successChance != null && scores[side].eligible);
  if (fixed !== -1) {
    if (randomInt(10000) < moves[fixed].successChance * 10000) return fixed;
    return scores[1 - fixed].eligible ? 1 - fixed : null;
  }
  if (scores[0].eligible !== scores[1].eligible) return scores[0].eligible ? 0 : 1;
  if (!scores[0].eligible) return null;
  if (rates[0] !== rates[1]) return rates[0] > rates[1] ? 0 : 1;
  const defense = tieWinner(moves[0], moves[1]);
  return defense === null ? null : defense ? 0 : 1;
}

// Store one canonical position from the host's perspective. Both people play
// by the fighter rules, including counters, training and the speed bonus.
export function resolveRound(game) {
  const { state, round, players, rules, seconds } = game;
  const start = state.arena ?? createArenaState();
  const moves = game.moves.map((input, side) => input
    ? choices(game, side).find(option => option.id === input.moveId) : null);
  const scores = moves.map((move, side) => {
    if (!move) return { eligible: false, total: 0 };
    const { order, elapsedMs } = game.moves[side];
    const { fighter } = players[side];
    const current = { ...view(start, side), arenaStreak: state.streaks?.[side],
      order: order.map(index => move.steps[index]), orderDurationMs: seconds * 1000, orderDeadline: seconds * 1000 };
    return scoreMove({ move, current, opposingMove: moves[1 - side], fighter,
      belt: rank(fighter).belt, settings: rules.outcome, submittedAt: elapsedMs });
  });
  const rates = scores.map(score => Math.round(score.total));
  const { mutualHold, forfeits, concededTo } = defenseDecision(moves, scores);
  const successfulSide = mutualHold ? null : pickWinner(moves, scores, rates);
  const winner = concededTo ?? successfulSide;
  const attack = moves[successfulSide];
  const succeeded = attack && (!attack.isSubmission || scores[winner].total >= 52);
  const strikes = [...(state.strikes ?? [0, 0])];
  const knockdown = Boolean(start.position === 'standing' && attack?.category === 'strike' && ++strikes[winner] === 3);
  if (knockdown) strikes[winner] = 0;
  const end = knockdown ? createArenaState('open-guard-top', actor(winner))
    : succeeded ? resolveArenaOutcome(start, attack, actor(winner), { opposingMove: moves[1 - winner] }) : start;
  const totals = sides.map(side => (state.scores?.[side] ?? 0) + Number(winner === side));
  const streaks = moves.map((move, side) => move ? nextArenaStreak(state.streaks?.[side], move.id) : state.streaks?.[side] ?? null);
  const misses = moves.map((move, side) => move ? 0 : (state.misses?.[side] ?? 0) + 1);
  const abandoned = misses.some(count => count >= 2);
  const finish = succeeded && attack.isSubmission;
  const decision = round >= 10 && totals[0] !== totals[1];
  const victor = finish ? winner : decision ? Number(totals[1] > totals[0]) : null;
  return {
    matchId: game.id, round, state: { arena: end, scores: totals, strikes, streaks, misses },
    result: { round, winner, moveId: succeeded ? attack.id : null, name: succeeded ? attack.name : null,
      names: moves.map(move => move?.name ?? 'Time expired'), rates, start, end, knockdown,
      takedownBonus: scores[0].takedownBonus || scores[1].takedownBonus || 0,
      defenseLimit: forfeits.some(Boolean) },
    winner: victor, draw: victor === null && (round >= 10 || abandoned), void: abandoned,
  };
}

function labels(player, filter) {
  const label = player?.character;
  const character = typeof label === 'string' && label.length <= 100 && !/[@\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(label)
    ? filter.safeFighterName(label) : 'Challenger';
  const name = player?.username && usernamePattern.test(player.username) && !filter.containsProfanity(player.username)
    ? player.username : null;
  return { name, character };
}

// These two counters come from the fighter's Tournament record. An older
// database may omit them, so don't substitute the fighter's Academy stats.
function lobbyRecord({ wins, losses } = {}) {
  return Number.isSafeInteger(wins) && wins >= 0 && Number.isSafeInteger(losses) && losses >= 0
    ? { wins, losses } : {};
}

function avatar(player, filter) {
  const { name, character } = labels(player, filter);
  const { fighter } = player;
  const { belt, stripes } = rank(fighter);
  return { name: name || character, belt, stripes, ...uniform(fighter), ...savedAthleteAppearance(fighter) };
}

// The wire format is an allowlist. Unsettled actions, account identifiers,
// progress, private labels and the opponent's options never leave the service.
function publicMatch(game, filter) {
  const { id, round, startsAt, deadline, seconds, side, players, state, moves, result, finished, reason } = game;
  const other = 1 - side;
  const won = winner => winner == null ? null : winner === side;
  const { points, outcome } = game.rules;
  const fighter = avatar(players[side], filter);
  // Older forfeits could name a winner without recording a win.
  const exitWin = finished && state.exitWin === true && won(game.winner) && !game.penalized
    && (reason === 'forfeit' || (reason === 'abandoned' && game.disconnected));
  return {
    id, round, startsAt, deadline, seconds, finished, reason, win: won(game.winner), points,
    paused: game.paused === true, disconnectAt: game.paused ? game.disconnectAt : null,
    disconnected: game.disconnected === true, penaltiesEnabled: game.penaltiesEnabled !== false,
    earned: reason === 'completed' ? (won(game.winner) ? points.win : points.loss)
      : exitWin ? points.win
      : game.penalized && (reason === 'forfeit' || reason === 'abandoned') ? -points.loss : 0,
    fighter, opponent: avatar(players[other], filter),
    defenseScore: defendPositionScore(players[side].fighter, fighter.belt, outcome),
    takedownVsStrikePercent: outcome.algorithm.takedownVsStrikePercent ?? matchupDefaults.takedownVsStrikePercent,
    position: view(state.arena, side).position,
    yourScore: state.scores?.[side] ?? 0, opponentScore: state.scores?.[other] ?? 0,
    yourStrikes: state.strikes?.[side] ?? 0, opponentStrikes: state.strikes?.[other] ?? 0,
    submitted: Boolean(moves[side]), opponentSubmitted: Boolean(moves[other]),
    streak: state.streaks?.[side] ?? null, options: finished ? [] : choices(game, side),
    result: result && {
      round: result.round, win: won(result.winner), moveId: result.moveId, name: result.name,
      yourMove: result.names[side], opponentMove: result.names[other],
      yourRate: result.rates[side], opponentRate: result.rates[other],
      start: view(result.start, side), end: view(result.end, side), knockdown: result.knockdown,
      defenseLimit: result.defenseLimit === true,
      takedownBonus: result.takedownBonus ?? 0,
    },
  };
}

const errors = {
  missing: 'This request has expired. Check the lobby and try again.',
  late: 'Time expired before your move reached the mat.',
  fighter: 'Sync your selected fighter before entering the lobby.',
  busy: 'That match is no longer available.',
  conflict: 'The match changed. Check the latest round and try again.',
};

// Share one settings read across lobby polls. A new pairing always reads
// fresh settings for the timer, bonuses and enabled techniques.
const lobbyCache = new WeakMap();
async function lobbySettings(readSettings, snapshot) {
  const cached = lobbyCache.get(readSettings);
  if (!snapshot && cached && cached.expires > Date.now()) return cached;
  const source = snapshot ?? (await readSettings()).snapshot;
  const settings = { filter: createNameFilter(storedBlockedWords(source)),
    weights: storedLeaderboardWeights(source), expires: Date.now() + 10000 };
  lobbyCache.set(readSettings, settings);
  return settings;
}

export async function tournament({ input, hash, uuid, call, reply, denied, readSettings }) {
  const { operation, seat, fighterId, matchId, round, moveId, order } = input;
  const payload = {};
  let snapshot;
  const invalid = () => reply(400, { message: 'Invalid tournament action.' });
  const failed = data => data.denied ? denied() : reply(409, { message: errors[data.error] ?? errors.conflict });
  async function act(action, fields = {}) {
    const { ok, data } = await call('/rest/v1/rpc/jq_tournament', { action, payload: { hash, ...fields } });
    if (!ok || !data || typeof data !== 'object') throw new Error('unavailable');
    return data;
  }
  if (operation === 'enter') {
    if (typeof fighterId !== 'string' || !fighterId || fighterId.length > 128) return invalid();
    payload.fighterId = fighterId;
  } else if (operation === 'join') {
    if (!uuid(seat)) return invalid();
    snapshot = (await readSettings()).snapshot;
    Object.assign(payload, { seat, seconds: storedTournamentSeconds(snapshot), rules: tournamentRules(snapshot) });
  } else if (operation === 'submit') {
    if (!uuid(matchId) || !Number.isInteger(round) || typeof moveId !== 'string' || !Array.isArray(order)) return invalid();
    const check = await act('status');
    if (check.denied || check.error) return failed(check);
    const game = check.match;
    if (!game || game.id !== matchId || game.round !== round || game.finished || game.paused || game.moves[game.side]) {
      return failed({ error: 'conflict' });
    }
    if (!validChoice(game, input)) return invalid();
    Object.assign(payload, { matchId, round, moveId, order });
  } else if (operation === 'dismiss' || (operation === 'leave' && matchId !== undefined)) {
    if (!uuid(matchId)) return invalid();
    payload.matchId = matchId;
  } else if (!['open', 'cancel', 'status', 'leave'].includes(operation)) return invalid();

  let data = await act(operation, payload);
  const game = data.match;
  if (game && !game.finished && !game.paused && (game.moves.every(Boolean) || data.now >= game.deadline)) {
    data = await act('resolve', resolveRound(game));
    // Both browsers can observe the same deadline. The transaction accepts
    // just the first resolution. Read the committed result in the other tab.
    if (data.error === 'conflict') data = await act('status');
  }
  if (data.denied || data.error) return failed(data);
  const { now, lobby, match } = data;
  if (!Number.isSafeInteger(now) || !Array.isArray(lobby)) return reply(503);
  const { filter, weights } = lobby.length || match ? await lobbySettings(readSettings, snapshot) : {};
  return reply(200, { now, seat: data.seat, lobby: lobby.map(row => ({
    seat: row.seat, status: row.status, ...labels(row.player, filter), ...lobbyRecord(row.player ?? {}),
    portrait: publicPortrait(row.player?.portrait), ...lobbySkill(row.player ?? {}, weights),
    ...(row.seat === data.seat && { fighterId: row.player?.fighter?.id }),
  })), match: match && publicMatch(match, filter) });
}
