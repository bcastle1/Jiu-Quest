import { allMoves, positionLabels } from '../data/curriculum.js';
import { configuredArenaMoves, hasArenaAnimation, isMoveVisible } from '../moveAvailability.js';
import { createArenaState, getArenaPositionLabel, getPositionForSide, moveAtStart } from './outcome.js';
import { arenaRoutes } from './positionActions.js';

export const mapPositions = Object.keys(positionLabels);
const alphabetic = [...allMoves].sort((a, b) => a.name.localeCompare(b.name));
const sharedNames = new Set(alphabetic.filter((move, i) => move.name === alphabetic[i - 1]?.name).map(move => move.name));
export const moveOptions = alphabetic.map(move => ({ id: move.id, label: adminMoveLabel(move) }));

export function adminMoveLabel(move) {
  if (!sharedNames.has(move.name)) return move.name;
  return move.name + (hasArenaAnimation(move) ? ' · Animated' : ' · No animation');
}

const stateAt = position => ({ ...createArenaState(position), npc: { belt: 'black' }, active: true, round: 2 });

export function routeResult({ move, from, position }) {
  if (move.isSubmission) return move.arenaEnd ? 'Submission win · ' + getArenaPositionLabel(position) : 'Submission win';
  return position === from ? 'Hold position' : getArenaPositionLabel(position);
}

// Re-evaluate the selected sequence against the draft. A changed destination
// can make a later move impossible, so stop at the last valid step.
export function tracePath(graph, steps) {
  const path = [steps[0]];
  for (const step of steps.slice(1)) {
    const from = path.at(-1).position;
    if (!step.move) {
      path.push({ position: getPositionForSide(from, 'opponent') });
      continue;
    }
    const edge = graph[from].find(item => item.move.id === step.move.id);
    if (!edge) break;
    path.push({ position: edge.position, move: edge.move, finish: edge.move.isSubmission });
    if (edge.move.isSubmission) break;
  }
  return path;
}

// Both views trace the same successful exchange, including the required
// opposing attack for counters and the Arena's fallback position actions.
export function techniqueMap(availability, arenaStarts, arenaEnds, arenaEndsByStart) {
  const moves = configuredArenaMoves(allMoves, arenaStarts, arenaEnds, arenaEndsByStart);
  const available = moves.filter(move => isMoveVisible(availability, move, 'arena'));
  return Object.fromEntries(mapPositions.map(from => {
    const state = stateAt(from);
    const options = { includeConditional: true };
    const enabled = arenaRoutes(state, 'fighter', available, options);
    const catalog = arenaRoutes(state, 'fighter', moves, options);
    const missing = catalog.filter(edge => !enabled.some(route => route.move === edge.move));
    return [from, [...enabled, ...missing].map(edge => {
      const { move, conditional } = edge;
      const on = enabled.includes(edge);
      const status = conditional && !edge.threat ? 'If needed' : move.voluntary ? 'Player choice' : move.type === 'position' ? 'Academy basic'
        : on ? 'Academy on' : available.includes(move) ? 'Attack off' : 'Academy off';
      return { ...edge, move: moveAtStart(move, from), enabled: on, status };
    })];
  }));
}

// These roles determine the order and density of the overview. Only the
// Arena graph determines which moves lead to a hub and what follows it.
const featured = {
  clinch: ['standing'],
  'side-top': ['standing', 'guard-top'],
  'mount-top': ['clinch', 'side-top', 'guard-bottom'],
  'back-control': ['mount-top', 'turtle-top'],
  'guard-bottom': ['mount-bottom', 'side-bottom'],
  'guard-top': ['mount-bottom'],
};

const advances = edge => !edge.move.isSubmission && edge.from !== edge.position;

export function flowLanes(graph, enabledOnly, showAll) {
  const visible = edge => (showAll || !edge.conditional) && (!enabledOnly || edge.enabled);
  const incoming = new Map(Object.keys(featured).map(role => [role, new Map()]));
  for (const edges of Object.values(graph)) {
    for (const edge of edges.filter(visible).filter(advances)) {
      const { from, position } = edge;
      if (!showAll && !featured[position]?.includes(from)) continue;
      if (!incoming.has(position)) incoming.set(position, new Map());
      const entries = incoming.get(position);
      if (!entries.has(from)) entries.set(from, []);
      entries.get(from).push(edge);
    }
  }
  const lanes = [];
  for (const [hub, entries] of incoming) {
    if (!entries.size) continue;
    const options = graph[hub].filter(visible);
    const finishes = options.filter(edge => edge.move.isSubmission);
    const moves = options.filter(advances);
    // In the overview show submissions first and one way to advance, or
    // several continuations if this role has no direct finish.
    const exits = [...finishes, ...moves.slice(0, showAll ? moves.length : finishes.length ? 1 : 3)];
    lanes.push({ hub, entries: [...entries], exits });
  }
  return lanes;
}
