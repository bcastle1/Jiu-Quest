// Plain text remains the scoring identity; formatting never changes step order.
export function stepRuns(move, step) {
  const index = move.steps.indexOf(step);
  return move.stepDetails?.[index]?.runs ?? [{ text: step, bold: false }];
}

export function groupTechniques(techniques, groups) {
  if (!techniques.some((move) => move.startingPositionId)) {
    return [{ id: 'all', label: '', moves: techniques }];
  }
  return groups.map((group) => ({ ...group, moves: techniques.filter((move) => move.startingPositionId === group.id) }))
    .filter((group) => group.moves.length);
}
