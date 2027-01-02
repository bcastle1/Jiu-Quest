import { hasRotoEdgeAnimation } from './rotoEdge.js';

// Keep these associations explicit. For instance, an arm triangle is not a
// triangle choke, and an ankle pick is not a double ankle sweep.
const lab = (id, label) => ({ id, label, page: 'lab' });
const film = (id, label) => ({ id, label, page: 'training' });

const closed = lab('guard-top', 'Closed guard');
const half = lab('half-guard-top', 'Half guard');
const back = lab('back-control', 'Back control');
const americana = film('americana-armlock', 'Americana');
const mountedArmbar = film('straight-armlock-mount', 'Armbar from mount');
const guardArmbar = film('straight-armlock-guard', 'Armbar from guard');
const rearChoke = film('rear-naked-choke', 'Rear naked choke');
const guillotine = film('guillotine-choke', 'Guillotine choke');
const defense = film('guillotine-defense', 'Guillotine defense');
const triangle = film('triangle-choke', 'Triangle choke');
const roll = film('trap-roll-escape', 'Trap and roll');
const punchBlock = film('trap-roll-punch-block', 'Trap and roll with punch block');
const elbow = film('elbow-escape-fish-hook', 'Elbow escape with fish hook');
const elevator = film('elevator-sweep', 'Elevator sweep');
const ankleSweep = film('double-ankle-sweep', 'Double ankle sweep');
const hookSweep = film('hook-sweep', 'Hook sweep');
const doubleLeg = film('double-leg-takedown', 'Double leg takedown');
const rearTakedown = film('rear-takedown', 'Rear takedown');

// Name the example on broad entries rather than implying a standalone lesson.
export const definitionDemos = {
  Americana: [americana],
  Armbar: [mountedArmbar, guardArmbar],
  'Back Control': [back],
  Base: [lab('standing', 'Standing base'), lab('kneeling', 'Kneeling base')],
  'Body Lock Takedown': [rearTakedown],
  Bridge: [roll, punchBlock],
  Choke: [rearChoke, guillotine, triangle],
  'Closed Guard': [closed],
  'Collar Tie': [film('elevator-sweep', 'Neck control in the elevator sweep')],
  'Double Leg Takedown': [doubleLeg],
  Escape: [roll, elbow, film('headlock-escape-2', 'Headlock Escape with Scissors Choke')],
  'Full Mount': [lab('mount-top', 'Mount')],
  'Gable Grip': [lab('gable-grip', 'Gable grip')],
  Gi: [lab('standing', 'Standing gi grips')],
  Guard: [closed, half],
  Guillotine: [guillotine, defense],
  'Half Guard': [half],
  'Hip Escape': [film('elbow-escape-fish-hook', 'Hip movement in the elbow escape')],
  Hook: [back, hookSweep],
  Kimura: [film('kimura-guard', 'Kimura from guard')],
  Lapel: [lab('kneeling', 'Lapel grip')],
  'Monkey Grip': [lab('monkey-grip', 'Monkey grip'), americana],
  'Mount Escape': [roll, punchBlock, elbow],
  Omoplata: [film('purple-omoplata', 'Omoplata chain')],
  'Open Guard': [ankleSweep, hookSweep],
  Overhook: [film('trap-roll-punch-block', 'Arm wrap in the trap and roll')],
  Posture: [lab('guard-top', 'Posture in closed guard')],
  'Rear Naked Choke': [rearChoke],
  'S-Grip': [lab('s-grip', 'S-grip'), rearTakedown],
  'Self-Defense': [film('standing-headlock-defense', 'Standing headlock defense'), defense],
  'Side Control': [lab('side-top', 'Side control')],
  Submission: [mountedArmbar, rearChoke],
  Sweep: [elevator, ankleSweep, hookSweep],
  Takedown: [doubleLeg, rearTakedown, film('hip-toss', 'Hip toss')],
  'Thumb Grip': [lab('thumb-grip', 'Thumb grip'), guardArmbar],
  Transition: [film('double-ankle-sweep', 'Guard to mount')],
  'Triangle Choke': [triangle],
  Turtle: [lab('turtle-top', 'Turtle control')],
  Underhook: [elevator],
};

export function availableDemos(trainingMoves) {
  const films = new Set(trainingMoves.filter(hasRotoEdgeAnimation).map(move => move.id));
  return Object.fromEntries(Object.entries(definitionDemos).map(([term, demos]) => [
    term, demos.filter(demo => demo.page === 'lab' || films.has(demo.id)),
  ]));
}

export function linkedPage(hash) {
  if (hash === '#tournament') return 'tournament';
  if (hash === '#definitions') return 'definitions';
  if (hash === '#lab') return 'grappling';
  if (/^#(lab|training)\/[a-z0-9-]+$/.test(hash)) return hash.slice(1);
  return null;
}
