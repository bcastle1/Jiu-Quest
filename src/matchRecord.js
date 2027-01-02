// Tournament results belong to the account service. Only add its three
// outcome counts for display so a cloud save cannot score them again.
export function matchRecord(fighter, roster) {
  const counts = roster?.find(row => row.fighterId === fighter.id)?.counts;
  const wins = counts?.tournament ?? 0;
  const losses = (counts?.lossTournament ?? 0) + (counts?.tournamentPenalty ?? 0);
  return {
    matches: fighter.matches + wins + losses,
    wins: fighter.wins + wins,
    losses: fighter.losses + losses,
    tournament: { wins, losses },
  };
}
