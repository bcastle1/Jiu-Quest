import { splitByAnimation } from './rotoEdge.js';

// Plain text remains the scoring identity; formatting never changes step order.
export function stepRuns(move, step) {
  const index = move.steps.indexOf(step);
  return move.stepDetails?.[index]?.runs ?? [{ text: step, bold: false }];
}

export function groupTechniques(techniques, groups) {
  // Group by position inside each section so later positions with films stay
  // above earlier positions without them. A single section needs no extra labels.
  const { animated, other } = splitByAnimation(techniques);
  if (!animated.length || !other.length) return byPosition(techniques, groups);
  const section = (moves, title) => byPosition(moves, groups).map(group => ({
    ...group,
    id: `${title}:${group.id}`,
    label: group.label ? `${title} · ${group.label}` : title,
  }));
  return [...section(animated, 'Animated techniques'), ...section(other, 'Other techniques')];
}

function byPosition(techniques, groups) {
  if (!techniques.some((move) => move.startingPositionId)) {
    return [{ id: 'all', label: '', moves: techniques }];
  }
  const sections = new Map(groups.map(({ id, label }) => [id, { id, label, moves: [] }]));
  for (const move of techniques) {
    const id = move.startingPositionId ?? 'other';
    if (!sections.has(id)) sections.set(id, { id, label: move.startingPosition ?? 'Other techniques', moves: [] });
    sections.get(id).moves.push(move);
  }
  return [...sections.values()].filter(group => group.moves.length);
}
