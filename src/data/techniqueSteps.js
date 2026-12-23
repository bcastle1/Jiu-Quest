// Plain text remains the scoring identity; formatting never changes step order.
export function stepRuns(move, step) {
  const index = move.steps.indexOf(step);
  return move.stepDetails?.[index]?.runs ?? [{ text: step, bold: false }];
}

export function groupTechniques(techniques, groups) {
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
