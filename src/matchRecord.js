function tournamentRecord(counts) {
  return {
    wins: counts?.tournament ?? 0,
    losses: (counts?.lossTournament ?? 0) + (counts?.tournamentPenalty ?? 0),
  };
}

// Standings already include Tournament results in the overall record.
// A penalty adds a loss to matches, but never to the paid match count.
export function leaderboardRecords({ matches, wins, counts }) {
  if (!counts || counts.win !== wins || counts.match + (counts.tournamentPenalty ?? 0) !== matches) return null;
  const tournament = tournamentRecord(counts);
  const academy = { wins: wins - tournament.wins, losses: matches - wins - tournament.losses };
  if (![academy.wins, academy.losses, tournament.wins, tournament.losses]
    .every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  return { academy, tournament };
}

// Only add Tournament results for display so a cloud save cannot score them again.
export function matchRecord(fighter, roster) {
  const { wins, losses } = tournamentRecord(roster?.find(row => row.fighterId === fighter.id)?.counts);
  return {
    matches: fighter.matches + wins + losses,
    wins: fighter.wins + wins,
    losses: fighter.losses + losses,
    tournament: { wins, losses },
  };
}
