import { BELTS } from '../data/curriculum.js';
import { canExecuteArenaMove, getPositionForSide, startsFrom } from './outcome.js';

// A player can reach a position before learning any of its follow-ups.
// Position decisions have no sequence to order, unlock no lessons and award no reps.
function action(id, name, starts, category, endsIn) {
  return {
    id: 'arena-' + id, name, starts, category, endsIn,
    type: 'position', good: starts, poor: [], weight: 88, isSubmission: category === 'submission',
  };
}

const actions = [
  action('pass', 'Pass to Side Control', ['guard-top', 'open-guard-top', 'half-guard-top', 'guard-side-top'], 'pass', 'side-top'),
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

// Protecting a position indefinitely cannot lead to a finish. Supply a way
// forward only when the available repertoire has none for this role.
function withContinuation(moves, position) {
  const next = actions.find(move => startsFrom(move, position));
  const canAdvance = moves.some(move => !move.isSubmission && move.category !== 'strike'
    && move.endsIn && move.endsIn !== position);
  const canFinish = moves.some(move => move.isSubmission);
  // Leave a route to mount when side control only offers a finish. At
  // mount, a transition to the back alone can lead to an endless cycle.
  if (position === 'mount-top' ? canFinish : canAdvance || (canFinish && position !== 'side-top')) return moves;
  return next ? [...moves, next] : moves;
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

// A selectable counter needs a possible threat. When the actual moves meet,
// it still has to answer the specific attack that was chosen.
export function playerOptions(current, unlockedMoves, arenaMoves) {
  const position = getPositionForSide(current);
  const moves = unlockedMoves.filter(move => startsFrom(move, position) && (
    canExecuteArenaMove(move, current, 'fighter')
    || matchingThreat(move, current, arenaMoves)
  ));
  // New matches still require a trained or explicitly enabled starter.
  return current.active && current.round > 1 ? withContinuation(moves, position) : moves;
}

export function npcResponses(current, opposingMove, arenaMoves) {
  const moves = arenaMoves.filter(move => rivalKnows(current.npc, move)
    && canExecuteArenaMove(move, current, 'opponent', opposingMove));
  return current.round > 1 ? withContinuation(moves, getPositionForSide(current, 'opponent')) : moves;
}
