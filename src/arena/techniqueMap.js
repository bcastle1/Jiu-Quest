import { allMoves, positionLabels } from '../data/curriculum.js';
import { isMoveVisible } from '../moveAvailability.js';
import { createArenaState, resolveArenaOutcome } from './outcome.js';
import { matchingThreat, playerOptions } from './positionActions.js';

export const mapPositions = Object.keys(positionLabels);
const stateAt = position => ({ ...createArenaState(position), npc: { belt: 'black' }, active: true, round: 2 });

// Both views trace the same successful exchange, including the required
// opposing attack for counters and the Arena's fallback position actions.
export function techniqueMap(availability) {
  const available = allMoves.filter(move => isMoveVisible(availability, move, 'arena'));
  return Object.fromEntries(mapPositions.map(from => {
    const state = stateAt(from);
    const enabled = playerOptions(state, available, available);
    const catalog = playerOptions(state, allMoves, allMoves);
    const moves = [...enabled, ...catalog.filter(move => !enabled.includes(move))];
    return [from, moves.map(move => {
      const threat = matchingThreat(move, state, allMoves);
      const { position } = resolveArenaOutcome(state, move, 'fighter', { opposingMove: threat });
      const on = enabled.includes(move);
      const status = move.type === 'position' ? 'Arena basic' : !available.includes(move) ? 'Arena off'
        : !on ? 'Attack off' : 'Arena on';
      return { from, move, threat, position, enabled: on, status };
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
  const visible = edge => !enabledOnly || edge.enabled;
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
