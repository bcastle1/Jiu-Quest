import { canExecuteArenaMove, createArenaState, getArenaPositionLabel, getPositionForSide, isStandUpCounter, moveAtStart, normalizeArenaState } from './outcome.js';
import { exchangePoses } from './continuity.js';
import { arenaRoutes, defendPosition } from './positionActions.js';
import { nextArenaStreak, repeatLimitReached } from './attempts.js';
import { matchPoints, submissionSpeedLimits, trainingPoints } from './bonuses.js';
import { describeSubmission, fighterSlot, matchNames, namedResult, opponentSlot } from './matchText.js';
import { npcBaseDifficulty } from '../rivalDifficulty.js';
import { matchupDefaults } from '../platformSettings.js';

const beltOrderBonus = { white: 0, blue: 6, purple: 10, brown: 14, black: 18 };
const clamp = value => Math.max(0, Math.min(100, value));

export function correctRatio(order, steps) {
  const correct = order.filter((step, index) => step === steps[index]).length;
  return correct / steps.length;
}

// Both athletes use the same role-specific preferences, after eligibility.
// A mount attack benefits from control. Guard instead favors the sweep or pass.
const advantages = {
  standing: { takedown: 4 },
  clinch: { takedown: 5, submission: 3 },
  'mount-top': { submission: 6 },
  'back-control': { submission: 8 },
  'side-top': { transition: 5, submission: 3 },
  'guard-bottom': { sweep: 5, submission: 2 },
  'open-guard-bottom': { sweep: 5 },
  'guard-top': { pass: 5 },
  'open-guard-top': { pass: 5 },
  'half-guard-top': { pass: 5 },
};

// Common opportunities within a legal role can increase a score but
// never override a required position or a counter's actual threat.
function positionBonus(move, position, reply) {
  if (move.poor.includes(position)) return -35;
  const base = move.good.includes(position) ? 10 : 3;
  // The weight rewards giving up control. Only an actual submission earns
  // the additional defensive bonus.
  if (move.voluntary && move.category === 'defense') return base + (reply?.isSubmission ? 12 : 0);
  const opportunity =
    isStandUpCounter(move, position, reply)
    || (move.id === 'elevator-sweep' && reply?.category === 'pass')
    || (move.id === 'elbow-escape-side' && reply?.endsIn === 'mount-top')
    || (move.id === 'pull-guard' && reply?.category === 'takedown')
    || (move.id === 'trap-roll-escape' && reply?.category === 'submission')
    || (move.id === 'guillotine-defense' && reply?.id === 'guillotine-choke')
    || (move.id === 'haymaker-defense' && reply?.id === 'basic-punch');
  return base + (advantages[position]?.[move.category] ?? 0) + (opportunity ? 6 : 0);
}

function categoryWeight(move, settings) {
  return settings.categoryWeights[move.category] ?? 1;
}

// The opponent can vary its play while favoring moves that fit the current
// position. Only replies legal against this specific attack enter the draw.
function chooseReply(current, move, arenaMoves, settings, roll) {
  const replies = arenaRoutes(current, 'opponent', arenaMoves, { opposingMove: move });
  const position = getPositionForSide(current, 'opponent');
  const weights = replies.map(({ move: reply }) => {
    const fit = positionBonus(reply, position, move) * settings.algorithm.scenarioBonus;
    const counter = canExecuteArenaMove(reply, current, 'opponent') ? 1 : 2;
    // Favor active replies over stalling, without weakening a defense once chosen.
    const preference = reply === defendPosition ? 0.1 : counter;
    return Math.max(1, reply.weight * categoryWeight(reply, settings) + fit) * preference;
  });
  let draw = roll * weights.reduce((sum, weight) => sum + weight, 0);
  return replies.find((_, index) => (draw -= weights[index]) < 0) ?? replies.at(-1) ?? null;
}

export function chooseResponse(current, move, arenaMoves, settings, roll) {
  return chooseReply(current, move, arenaMoves, settings, roll)?.move ?? null;
}

// Apply the matchup only after the rival has chosen a legal reply. Scale the
// full exchange rate before rounding, with the same cap for both fighters.
function exchangeRate(total, current, move, opposingMove, opposingSide, algorithm) {
  const againstStrike = move?.category === 'takedown' && opposingMove?.category === 'strike'
    && getPositionForSide(current) === 'standing'
    && canExecuteArenaMove(opposingMove, current, opposingSide, move);
  const takedownBonus = againstStrike ? algorithm.takedownVsStrikePercent ?? matchupDefaults.takedownVsStrikePercent : 0;
  const factor = move?.id === defendPosition.id
    ? (algorithm.defendPositionPercent ?? matchupDefaults.defendPositionPercent) / 100
    : 1 + takedownBonus / 100;
  return { total: clamp(total * factor), takedownBonus };
}

// Use the current published window and click time, even after a delayed tick.
function submissionTiming({ orderDeadline, orderDurationMs }, submittedAt) {
  if (!Number.isFinite(submittedAt) || !Number.isFinite(orderDeadline)
    || !Number.isFinite(orderDurationMs) || orderDurationMs <= 0) return null;
  const remainingMs = Math.max(0, Math.min(orderDurationMs, orderDeadline - submittedAt));
  return { durationMs: orderDurationMs, remainingMs };
}

function applySubmissionSpeed(rate, timing, weight, perfect) {
  const { maxBonus, baseCap } = submissionSpeedLimits(weight);
  if (!maxBonus || !timing) return { total: rate, speedBonus: 0 };
  const remaining = timing.remainingMs / timing.durationMs;
  // An imperfect order must not be able to bypass the cap by skipping the bonus.
  const base = Math.min(rate, baseCap);
  const total = clamp(base + (perfect ? remaining * maxBonus : 0));
  return { total, speedBonus: Math.round(total) - Math.round(base) };
}

export function scoreMove({ move, current, opposingMove, fighter, settings, belt, submittedAt }) {
  const timed = move && move.type !== 'position';
  const timing = timed && current ? submissionTiming(current, submittedAt) : null;
  // Ineligible also rules out a defense winning a 0–0 tie or a fixed-odds roll.
  if (move && repeatLimitReached(current?.arenaStreak, move.id)) {
    return { total: 0, eligible: false, repeatLimit: true, timing, speedBonus: 0 };
  }
  if (!canExecuteArenaMove(move, current, 'fighter', opposingMove)) return { total: 0, eligible: false, timing, speedBonus: 0 };
  if (move.successChance != null) {
    return { total: move.successChance * 100, eligible: true, ratio: 0, trainingBonus: 0, matchBonus: 0, rankBonus: 0, scenario: 0 };
  }
  const { algorithm } = settings;
  const ratio = move.type === 'position' ? 0 : correctRatio(current.order, move.steps);
  const trainingBonus = trainingPoints(fighter.progress?.[move.id] ?? 0, algorithm);
  const matchBonus = matchPoints(fighter.matches ?? 0, algorithm);
  const rankBonus = (beltOrderBonus[belt] ?? 0) * algorithm.beltBonus;
  const scenario = positionBonus(move, getPositionForSide(current), opposingMove);
  const penalty = move.type === 'basic' ? algorithm.basicMovePenalty : 1;
  const total = (
    move.weight * algorithm.baseTechnique * categoryWeight(move, settings) * penalty +
    ratio * 35 * algorithm.stepAccuracy + trainingBonus + matchBonus + rankBonus +
    scenario * algorithm.scenarioBonus
  ) / 1.55;
  const rate = exchangeRate(total, current, move, opposingMove, 'opponent', algorithm);
  const perfect = timed && ratio === 1 && current.order.length === move.steps.length;
  return {
    ...rate, timing,
    ...(timed && applySubmissionSpeed(rate.total, timing, algorithm.submissionSpeed, perfect)),
    eligible: true, ratio, trainingBonus, matchBonus, rankBonus, scenario,
  };
}

// Defend Position has identical fit in every position and no timing bonus.
// Its fourth-attempt warning replaces this preview when it cannot score.
export function defendPositionScore(fighter, belt, settings) {
  return Math.round(scoreMove({ move: defendPosition, current: createArenaState(), fighter, belt, settings }).total);
}

export function scoreNpc({ current, move, opposingMove, settings, variance }) {
  if (move && repeatLimitReached(current.opponentStreak, move.id)) {
    return { total: 0, eligible: false, repeatLimit: true };
  }
  if (move && !canExecuteArenaMove(move, current, 'opponent', opposingMove)) return { total: 0, eligible: false };
  const { npc } = current;
  const base = npcBaseDifficulty(npc);
  // With no reply the opponent can resist, but cannot advance or submit.
  const scenario = move ? positionBonus(move, getPositionForSide(current, 'opponent'), opposingMove) : 0;
  const category = move ? categoryWeight(move, settings) : 1;
  const total = base * category + variance * settings.algorithm.npcVariance
    + (npc.stripes ?? 0) * 2 + scenario * settings.algorithm.scenarioBonus;
  return { ...exchangeRate(total, current, move, opposingMove, 'fighter', settings.algorithm), eligible: true, scenario };
}

// A single defense or escape wins a tie. With no unique defender, neither
// fighter earns the exchange or gets to apply a technique.
export function tieWinner(move, reply) {
  const defensive = technique => technique?.category === 'defense' || technique?.category === 'escape';
  const playerDefends = defensive(move);
  return playerDefends === defensive(reply) ? null : playerDefends;
}

// Both modes separate a conceded exchange from a successful technique.
// A missed turn, failed roll or ineligible counter still cannot land.
export function defenseDecision(moves, scores) {
  const defending = moves.map(move => move?.id === defendPosition.id);
  const forfeits = defending.map((hold, side) => hold && scores[side].repeatLimit === true);
  const concededTo = forfeits[0] === forfeits[1] ? null : forfeits[0] ? 1 : 0;
  return { forfeits, concededTo, mutualHold: defending.every(Boolean) && concededTo === null };
}

// Draws are supplied before the React update so a replay resolves identically.
export function settleExchange(current, { fighter, belt, settings, arenaMoves, unlockedMoves, draw, variance, chanceRoll, timestamp, submittedAt, action }) {
  if (!current.active || current.phase !== (action ? 'selecting' : 'ordering')) return current;
  const choices = arenaRoutes(current, 'fighter', arenaMoves, { unlockedMoves });
  const choice = choices.find(edge => edge.move.id === (action?.id ?? current.selectedMoveId));
  const move = choice?.move;
  if (action && (move !== action || move.type !== 'position')) return current;
  if (action?.successChance != null && !(chanceRoll >= 0 && chanceRoll < 1)) return current;
  const cleared = { selectedMoveId: null, order: [], secondsLeft: 0, orderDeadline: null, orderDurationMs: 0, greeting: false };
  if (!move || (!action && move.type === 'position')) return { ...current, ...cleared, phase: 'selecting' };

  const replyRoute = chooseReply(current, move, arenaMoves, settings, draw);
  const npcMove = replyRoute?.move ?? null;
  const playerScore = scoreMove({ move, current, opposingMove: npcMove, fighter, settings, belt, submittedAt });
  const npcScore = scoreNpc({ move: npcMove, current, opposingMove: move, settings, variance });
  // Compare the same percentages shown in the exchange history. Fixed odds
  // use their own roll, and a counter without its required threat cannot tie.
  const playerRate = Math.round(playerScore.total);
  const npcRate = Math.round(npcScore.total);
  const { forfeits: [playerForfeit, npcForfeit], mutualHold, concededTo } =
    defenseDecision([move, npcMove], [playerScore, npcScore]);
  const tied = move.successChance == null && playerScore.eligible && npcScore.eligible && playerRate === npcRate;
  let moveWins = tied ? tieWinner(move, npcMove)
    : playerScore.eligible && (move.successChance != null ? chanceRoll < move.successChance : playerRate > npcRate);
  if (mutualHold || (moveWins === false && npcScore.repeatLimit)) moveWins = null;
  const playerWins = concededTo === null ? moveWins : concededTo === 0;
  const start = normalizeArenaState(current);
  const { end: next, move: winnerMove, headlineParts, finished, startedFrom, defense, strikesLanded, knockdown } =
    resolveTechniques(current, { start, choice, replyRoute, playerWins: moveWins, playerScore, npcScore });
  const feedback = playerForfeit && npcForfeit ? 'Both fighters exceeded the defense limit. '
    : playerForfeit ? 'You defended more than three times in a row and lost the exchange. '
    : playerScore.repeatLimit ? 'Repeat limit reached. Try a different move first. '
    : playerScore.eligible ? '' : `${move.name} needed a different attack. `;
  const reply = npcMove?.name ?? 'resistance';
  const lineParts = move.successChance != null
    ? [`${feedback}${move.name} · ${playerRate}% chance · ${moveWins ? 'Succeeded' : 'Failed'} against ${reply}${npcScore.repeatLimit ? ' 0%' : ''}.`]
    : [feedback, fighterSlot, ` · ${move.name} ${playerRate}% vs. `, opponentSlot, ` · ${reply} ${npcRate}%.`];
  if (npcForfeit && !playerForfeit) lineParts.push(' ', opponentSlot, ' exceeded the defense limit and lost the exchange.');
  else if (npcScore.repeatLimit && !npcForfeit) lineParts.push(' ', opponentSlot, ' reached the repeat limit.');
  if (tied && playerWins !== null) lineParts.push(' Defense wins the tie.');
  const takedownBonus = playerScore.takedownBonus || npcScore.takedownBonus;
  if (takedownBonus) lineParts.push(` Takedown vs. strike +${takedownBonus}% (max 100%).`);
  const submission = describeSubmission(playerScore);
  const historyLine = submission
    ? [...lineParts, ` ${submission.timeLabel} ${submission.time} · Speed bonus ${submission.bonus}.`]
    : lineParts;
  const positionLabel = getArenaPositionLabel(next);
  const result = namedResult({
    round: current.round, playerWins, actorIsPlayer: playerWins,
    matchPlayerWins: finished ? playerWins : null, finished,
    outcome: finished ? 'submission' : playerWins === null ? 'tie' : 'exchange',
    techniqueName: winnerMove?.name ?? null, headlineParts, lineParts,
    winningTechniqueName: finished ? winnerMove.name : null,
    defense, move: winnerMove, startedFrom, start, end: next, knockdown,
    fighterMoveId: move.id, opponentMoveId: npcMove?.id ?? null,
    animationSignal: `${winnerMove?.id ?? 'resisted'}-${current.round}-${timestamp}`,
    animationSucceeded: Boolean(winnerMove && winnerMove.type !== 'position'),
    playerScore, npcScore, positionLabel, submission,
  }, matchNames(fighter.name, current.npc.name));
  Object.assign(result, exchangePoses(current.result, result));
  const logEntry = finished
    ? [...headlineParts, '. ', playerWins ? opponentSlot : fighterSlot, ' taps.']
    : [...headlineParts, ' · ', positionLabel];
  return {
    ...current, ...cleared, ...next, result, strikesLanded,
    arenaStreak: nextArenaStreak(current.arenaStreak, move.id),
    opponentStreak: npcMove ? nextArenaStreak(current.opponentStreak, npcMove.id) : current.opponentStreak,
    phase: finished ? 'finished' : 'result',
    active: !finished,
    round: finished ? current.round : current.round + 1,
    playerExchanges: (current.playerExchanges ?? 0) + (playerWins === true ? 1 : 0),
    npcExchanges: (current.npcExchanges ?? 0) + (playerWins === false ? 1 : 0),
    log: [logEntry, historyLine, ...current.log].slice(0, 8),
  };
}

function resolveTechniques(current, { start, choice, replyRoute, playerWins, playerScore, npcScore }) {
  const strikesLanded = { fighter: 0, opponent: 0, ...current.strikesLanded };
  if (playerWins === null) {
    const held = choice.move === defendPosition && replyRoute?.move === defendPosition;
    return {
      move: null, startedFrom: null, defense: null, finished: false, end: start,
      strikesLanded, knockdown: false,
      headlineParts: [held ? 'Both fighters defend. Position unchanged.'
        : npcScore.repeatLimit ? 'Both moves failed. Both fighters hold position.' : 'Exchange tied. Both fighters hold position.'],
    };
  }
  const move = choice.move;
  const npcMove = replyRoute?.move ?? null;
  const actor = playerWins ? 'fighter' : 'opponent';
  const actorSlot = playerWins ? fighterSlot : opponentSlot;
  const otherSlot = playerWins ? opponentSlot : fighterSlot;
  const attack = playerWins ? move : npcMove;
  const winningRoute = playerWins ? choice : replyRoute;
  const score = playerWins ? playerScore.total : npcScore.total;
  // A weak submission can be defended even when it wins the exchange. It
  // cannot trigger a finish animation, a change of position or a match record.
  const defended = attack?.isSubmission && score < 52;
  const winnerMove = defended || !attack ? null : moveAtStart(attack, winningRoute.from);
  const finished = winnerMove?.isSubmission === true;
  // A defended submission reverses the roles even though the attacker
  // outscored the defender. Otherwise the winner stops the opposing
  // attempt, with or without a successful counter of its own.
  const opposingAttempt = playerWins ? (npcScore.eligible ? npcMove : null) : (playerScore.eligible ? move : null);
  const stopped = defended ? attack : opposingAttempt;
  // A voluntary position change isn't an attack for the announcer to call.
  const defense = !finished && stopped && !stopped.voluntary && stopped.category !== 'defense' ? {
    defenderIsPlayer: defended ? !playerWins : playerWins,
    moveId: stopped.id,
  } : null;
  if (start.position === 'standing' && winnerMove?.category === 'strike') {
    const hits = strikesLanded[actor] + 1;
    const knockdown = hits === 3;
    strikesLanded[actor] = knockdown ? 0 : hits;
    const headlineParts = knockdown
      ? [actorSlot, ` lands ${winnerMove.name} (3/3) and knocks `, otherSlot, ' down']
      : [actorSlot, ` lands ${winnerMove.name} (${hits}/3)`];
    return {
      defense, move: winnerMove, startedFrom: 'standing', finished: false, headlineParts,
      strikesLanded, knockdown, end: knockdown ? createArenaState('open-guard-top', actor) : winningRoute.next,
    };
  }
  const next = winnerMove ? winningRoute.next : start;
  const techniqueName = winnerMove?.name ?? null;
  const headlineParts = finished ? [actorSlot, ` wins by submission with ${techniqueName}`]
    : defended ? [otherSlot, ` defends ${attack.name}. No tap.`]
    : winnerMove === defendPosition ? [actorSlot, ' defends and holds position']
    : winnerMove?.id === 'arena-break-guard' ? [actorSlot, ' breaks guard and stands up. ', otherSlot, ' stays seated.']
    : winnerMove?.id === 'arena-stand-up' ? [actorSlot, ' stands back up']
    : isStandUpCounter(winnerMove, getPositionForSide(current, actor), stopped)
      ? [actorSlot, ' catches ', otherSlot, ` with ${winnerMove.name} on the way up`]
    : winnerMove?.voluntary && stopped?.isSubmission ? [actorSlot, ` changes position to stop ${stopped.name}`]
    : winnerMove?.id === 'arena-sit-guard' ? [actorSlot, ' sits into open guard']
    : winnerMove?.voluntary ? [actorSlot, ' changes position']
    : winnerMove ? [actorSlot, ` successfully executes ${techniqueName}`]
    : [actorSlot, ` resists ${move.name} and holds position`];
  return {
    defense, move: winnerMove, startedFrom: getPositionForSide(current, actor), end: next, finished, headlineParts,
    strikesLanded, knockdown: false,
  };
}
