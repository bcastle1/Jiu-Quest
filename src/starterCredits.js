// New lessons count toward promotion without raising the original rank threshold.
export const BLUE_BELT_REQUIREMENT = 36;

// Only the progress bundled with a fighter is excluded from competition.
export const starterCredits = {
  gus: {
    wins: 75, losses: 45, matches: 120,
    progress: {
      "double-leg-takedown": 50,
      "hip-toss": 35,
      "guillotine-choke": 30,
      "trap-roll-escape": 40,
      "elbow-escape-fish-hook": 20,
      "elevator-sweep": 20,
      "triangle-choke": 25,
      "double-ankle-sweep": 15,
      "straight-armlock-mount": 30,
      "rear-naked-choke": 35,
    },
  },
  ryon: {
    wins: 0, losses: 0, matches: 0,
    progress: {
      "take-the-back-mount": 4,
      "rear-naked-choke": 3,
      "establish-clinch": 5,
      "trap-roll-escape": 5,
    },
  },
};

export function starterCreditFor(fighter) {
  if (["gus", "ryon", "cleared"].includes(fighter.starterCredit)) return fighter.starterCredit;
  // Only infer credit for old saves. A new fighter can reach these totals
  // entirely through play. A renamed Gus can have any ID and appearance.
  if (fighter.winsByMode) return;
  const { gus, ryon } = starterCredits;
  const hasReps = starter => Object.entries(starter.progress).every(([id, reps]) => fighter.progress?.[id] >= reps);
  if (fighter.matches >= gus.matches && fighter.wins >= gus.wins && fighter.losses >= gus.losses && hasReps(gus)) {
    // A fully mastered custom fighter can also exceed every threshold.
    // For an unrecognized ID and name, require a remaining partial seed.
    if (/^fighter-(gus(-\d+)?|ryon)$/.test(fighter.id) || /^\s*gus\s*$/i.test(fighter.name)
        || Object.entries(gus.progress).some(([id, reps]) => reps < 50 && fighter.progress[id] === reps)) return "gus";
  }
  if (fighter.id === "fighter-ryon" && hasReps(ryon)) return "ryon";
}
