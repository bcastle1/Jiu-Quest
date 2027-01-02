import { BELTS, positionLabels } from '../data/curriculum.js';
import { canExecuteArenaMove, getPositionForSide, isStandUpCounter, resolveArenaOutcome, startsFrom } from './outcome.js';

// A player can reach a position before learning any of its follow-ups.
// Position decisions have no sequence to order, unlock no lessons and award no reps.
function action(id, name, starts, category, endsIn) {
  return {
    id: 'arena-' + id, name, starts, category, endsIn,
    type: 'position', good: starts, poor: [], weight: 88, isSubmission: category === 'submission',
  };
}

// A null destination holds the exact position and controller for either side.
export const defendPosition = action('defend', 'Defend Position', Object.keys(positionLabels), 'defense', null);

export function strikeBonusHint(percent) {
  return percent ? `A takedown against a punch or kick gets a ${percent}% bonus, up to 100%.`
    : 'No takedown bonus against punches or kicks.';
}

const pass = action('pass', 'Pass to Side Control', ['guard-top', 'open-guard-top', 'half-guard-top', 'guard-side-top'], 'pass', 'side-top');
const openGuardPass = {
  ...pass, name: 'Pass Guard to Side Mount',
  scenario: 'Try to get past their legs and secure side control. They can counter with a sweep.',
};

const actions = [
  pass,
  action('mount', 'Advance to Mount', ['side-top', 'headlock-top'], 'transition', 'mount-top'),
  action('recover', 'Recover Guard', ['side-bottom', 'mount-bottom', 'half-guard-bottom', 'headlock', 'guard-side-bottom'], 'escape', 'guard-bottom'),
  action('sweep', 'Sweep to Top', ['guard-bottom', 'open-guard-bottom'], 'sweep', 'guard-top'),
  action('back-escape', 'Escape Back Control', ['back-defending'], 'escape', 'guard-bottom'),
  action('turtle-escape', 'Regain Guard', ['turtle-bottom'], 'escape', 'guard-bottom'),
  action('turtle-ride', 'Secure Back Control', ['turtle-top'], 'transition', 'back-control'),
  action('back-to-mount', 'Follow the Turn to Mount', ['back-control'], 'transition', 'mount-top'),
  action('collar-choke', 'Cross Collar Choke', ['mount-top'], 'submission', 'mount-top'),
  action('clinch-entry', 'Drag to Guard', ['standing', 'clinch', 'kneeling', 'scramble'], 'transition', 'guard-bottom'),
  action('turn-in', 'Turn Into the Clinch', ['rear-clinch-defending', 'standing-headlock'], 'escape', 'clinch'),
  action('mat-return', 'Guide to the Mat', ['rear-clinch', 'standing-headlock-top'], 'takedown', 'side-top'),
];

// Conceding control is a one-exchange player decision, not a lesson or a
// random rival reply. Keep the move objects stable for settleExchange.
function defensiveSwitch(id, name, starts, endsIn, scenario) {
  return {
    ...action(id, name, starts, 'defense', endsIn),
    voluntary: true, weight: 140, scenario,
  };
}

// Getting to your feet exposes the legs. Keep the ordinary transition weight.
const standUp = {
  ...action('stand-up', 'Stand Back Up', ['open-guard-bottom'], 'transition', 'standing'),
  voluntary: true, scenario: 'Your opponent can catch you with a takedown as you rise.',
};

// A one-exchange attempt until a guard break lesson is available.
const breakGuardChance = 0.5;
const breakGuard = {
  ...action('break-guard', 'Break Guard and Stand Up', ['guard-top'], 'transition', 'open-guard-top'),
  voluntary: true, successChance: breakGuardChance,
  scenario: `${breakGuardChance * 100}% chance to stand up with your opponent seated. They can counter a failed attempt.`,
};

const switches = [
  standUp,
  breakGuard,
  defensiveSwitch('sit-guard', 'Sit to Open Guard', ['standing'], 'open-guard-bottom',
    'Sit facing your standing opponent to set up a sweep.'),
  defensiveSwitch('slide-side', 'Slide to Side Mount', ['mount-top'], 'side-top',
    'Give up full mount and keep top control.'),
  defensiveSwitch('pull-guard', 'Pull into Your Guard', ['mount-top', 'side-top'], 'guard-bottom',
    'Give up the pin to attack from your back.'),
  defensiveSwitch('yield-guard', 'Enter Their Guard', ['mount-top', 'side-top', 'open-guard-top'], 'guard-top',
    'Stay on top and let them close guard around you.'),
  defensiveSwitch('half-bottom', 'Switch to Half Guard', ['guard-bottom'], 'half-guard-bottom',
    'Release one leg and keep the other trapped.'),
  defensiveSwitch('half-top', 'Move to Top Half Guard', ['guard-top'], 'half-guard-top',
    'Free one leg to disrupt a submission from their guard.'),
];

// Protecting a position indefinitely cannot lead to a finish. Supply a way
// forward only when the available repertoire has none for this role.
function needsContinuation(routes, position) {
  const canAdvance = routes.some(route => !route.move.isSubmission && route.position !== position);
  const canFinish = routes.some(route => route.move.isSubmission);
  // Keep a path to pass guard or advance to mount even with a submission learned.
  if (position === 'mount-top') return !canFinish;
  return !canAdvance && (!canFinish || position === 'guard-top' || position === 'side-top');
}

function rivalKnows(npc, move) {
  return move.belt === 'white' || (!move.preview && BELTS.indexOf(move.belt) <= Math.max(1, BELTS.indexOf(npc.belt) + 1));
}

export function matchingThreat(move, current, arenaMoves) {
  if (canExecuteArenaMove(move, current, 'fighter')) return null;
  return arenaMoves.find(threat => rivalKnows(current.npc, threat)
    && canExecuteArenaMove(threat, current, 'opponent', move)
    && canExecuteArenaMove(move, current, 'fighter', threat));
}

// The chart and both athletes share these edges. 'from' and 'position' are
// relative to the actor. 'next' always retains the player's world state.
// A counter can be proposed against a possible threat but only scores when
// the actual attack matches. The rival already knows which attack was chosen.
export function arenaRoutes(current, side, arenaMoves, {
  unlockedMoves = arenaMoves, opposingMove = null, includeConditional = false,
} = {}) {
  const from = getPositionForSide(current, side);
  const routes = [];
  function append(move, threat, conditional = false) {
    const next = resolveArenaOutcome(current, move, side, { opposingMove: threat });
    routes.push({ from, move, threat, next, position: getPositionForSide(next, side), conditional });
  }
  for (const move of arenaMoves) {
    if (!startsFrom(move, from)) continue;
    if (side === 'fighter' ? !unlockedMoves.includes(move) : !rivalKnows(current.npc, move)) continue;
    if (canExecuteArenaMove(move, current, side)) {
      append(move, null);
    } else {
      const threat = side === 'fighter' ? matchingThreat(move, current, arenaMoves) : opposingMove;
      if (threat && canExecuteArenaMove(move, current, side, threat)) append(move, threat);
    }
  }
  // A starter strike still leaves a ground specialist without a grappling
  // entry. Keep Drag to Guard until a standing technique fills that gap.
  const groundOnlyStart = side === 'fighter' && from === 'standing'
    && routes.every(route => route.move.category === 'strike')
    && unlockedMoves.some(move => arenaMoves.includes(move) && !startsFrom(move, 'standing'));
  // A standing player can always try the basic pass alongside learned passes.
  const continuing = current.active && current.round > 1;
  if (side === 'fighter' && from === 'open-guard-top'
      && (continuing || unlockedMoves.some(move => arenaMoves.includes(move)))) {
    append(openGuardPass, null);
  } else if (groundOnlyStart || (current.round > 1 && (side === 'opponent' || current.active))) {
    const basic = actions.find(move => startsFrom(move, from));
    const needed = needsContinuation(routes, from);
    if (basic && (needed || includeConditional)) append(basic, null, !needed);
  }
  // Keep guard passes in the draw. Only an actual attempt to stand exposes
  // the player to an enabled shot. The full chart shows it as conditional.
  if (from === 'open-guard-top' && (side === 'opponent' ? opposingMove === standUp : includeConditional)) {
    for (const move of arenaMoves) {
      if (!isStandUpCounter(move, from, standUp)) continue;
      if (side === 'opponent' ? rivalKnows(current.npc, move) : unlockedMoves.includes(move)) {
        append(move, standUp, side === 'fighter');
      }
    }
  }
  // Evaluate fallback moves first. Retreating must never replace the only
  // pass, sweep or finish, or let a player start without an unlocked move.
  if (side === 'fighter' && current.active && routes.length) {
    for (const move of switches) {
      if (startsFrom(move, from)) append(move, null);
    }
  }
  // Never displace a fallback or open a match with only a hold available.
  if (current.active && routes.length) append(defendPosition, null);
  return routes;
}

export function playerOptions(current, unlockedMoves, arenaMoves) {
  return arenaRoutes(current, 'fighter', arenaMoves, { unlockedMoves }).map(route => route.move);
}

export function npcResponses(current, opposingMove, arenaMoves) {
  return arenaRoutes(current, 'opponent', arenaMoves, { opposingMove }).map(route => route.move);
}
