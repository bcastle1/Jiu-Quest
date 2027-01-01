// Arena positions are always stored from the player's ("fighter") perspective.
// A technique's endsIn, however, is written from its performer's perspective.
// Keeping these separate prevents an NPC takedown from making the player top.
const SIDES = new Set(["fighter", "opponent"]);
const NEUTRAL = new Set(["standing", "kneeling", "clinch", "scramble"]);
const DOMINANT = new Set(["side", "mount", "back", "turtle", "headlock", "standing-headlock", "rear-clinch"]);
const CONTROL_ONLY = new Set(["back", "standing-headlock", "rear-clinch"]);

export function otherArenaSide(side) {
  return side === "fighter" ? "opponent" : side === "opponent" ? "fighter" : null;
}

function parsePosition(position) {
  if (typeof position !== "string") return null;
  const token = position.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().replaceAll("_", "-");
  if (NEUTRAL.has(token)) return { family: token, role: null };
  const aliases = {
    guard: ["guard", "top"], "closed-guard": ["guard", "bottom"],
    "guard-top": ["guard", "top"], "guard-bottom": ["guard", "bottom"],
    "open-guard-top": ["open-guard", "top"], "open-guard-bottom": ["open-guard", "bottom"],
    "guard-side-top": ["guard-side", "top"], "guard-side-bottom": ["guard-side", "bottom"],
    "rear-clinch": ["rear-clinch", "top"], "rear-clinch-defending": ["rear-clinch", "bottom"],
    "standing-headlock": ["standing-headlock", "bottom"], "standing-headlock-top": ["standing-headlock", "top"],
    "half-guard": ["half-guard", "top"], "half-guard-top": ["half-guard", "top"],
    "half-guard-bottom": ["half-guard", "bottom"],
    "side-control": ["side", "top"], "side-top": ["side", "top"],
    "side-control-top": ["side", "top"], "side-bottom": ["side", "bottom"],
    "side-control-bottom": ["side", "bottom"],
    mount: ["mount", "top"], "mount-top": ["mount", "top"], "mount-bottom": ["mount", "bottom"],
    back: ["back", "top"], "back-control": ["back", "top"], "back-defending": ["back", "bottom"],
    "back-top": ["back", "top"], "back-bottom": ["back", "bottom"],
    turtle: ["turtle", "bottom"], "turtle-top": ["turtle", "top"], "turtle-bottom": ["turtle", "bottom"],
    headlock: ["headlock", "bottom"], "headlock-top": ["headlock", "top"],
  };
  const match = Object.hasOwn(aliases, token) ? aliases[token] : null;
  return match ? { family: match[0], role: match[1] } : null;
}

function stateFromRoles(family, topSide, controlSide) {
  if (NEUTRAL.has(family)) return { position: family, topSide: null, controlSide: null };
  const leadSide = CONTROL_ONLY.has(family) ? controlSide : topSide;
  const role = leadSide === "opponent" ? "bottom" : "top";
  let position = `${family}-${role}`;
  if (family === "back") position = role === "top" ? "back-control" : "back-defending";
  if (family === "headlock") position = role === "top" ? "headlock-top" : "headlock";
  if (family === "standing-headlock") position = role === "top" ? "standing-headlock-top" : "standing-headlock";
  if (family === "rear-clinch") position = role === "top" ? "rear-clinch" : "rear-clinch-defending";
  return {
    position,
    topSide: CONTROL_ONLY.has(family) ? null : leadSide,
    controlSide: DOMINANT.has(family) ? leadSide : null,
  };
}

/** Create a position using a technique actor's perspective; defaults to the player. */
export function createArenaState(position = "standing", actorSide = "fighter") {
  const parsed = parsePosition(position);
  if (!parsed || !SIDES.has(actorSide)) return stateFromRoles("standing", null, null);
  const leadSide = parsed.role === "bottom" ? otherArenaSide(actorSide) : actorSide;
  return stateFromRoles(parsed.family, leadSide, leadSide);
}

/** Accepts legacy position strings and existing combat objects without mutating either. */
export function normalizeArenaState(current = "standing") {
  const source = typeof current === "string" ? { position: current } : current ?? {};
  const parsed = parsePosition(source.position);
  if (!parsed) return createArenaState();
  const inferred = createArenaState(source.position);
  const topSide = SIDES.has(source.topSide) ? source.topSide : inferred.topSide;
  const controlSide = SIDES.has(source.controlSide) ? source.controlSide : topSide ?? inferred.controlSide;
  return stateFromRoles(parsed.family, topSide, controlSide);
}

/** The curriculum position to use when choosing/scoring moves for the given side. */
export function getPositionForSide(current, side = "fighter") {
  const state = normalizeArenaState(current);
  if (side !== "opponent") return state.position;
  const parsed = parsePosition(state.position);
  return stateFromRoles(parsed.family, otherArenaSide(state.topSide), otherArenaSide(state.controlSide)).position;
}

// Eligibility is absolute. A high score can never make up for the wrong role.
export function startsFrom(move, position) {
  return Array.isArray(move?.starts) && move.starts.includes(position);
}

// Only a fighter who is already standing over open guard can attack the
// legs as the other fighter rises. A custom selection replaces this implicit
// route so that a takedown can never appear twice or from an unselected role.
export function isStandUpCounter(move, position, opposingMove) {
  return !move?.lessonStarts && position === 'open-guard-top' && opposingMove?.id === 'arena-stand-up'
    && (move?.id === 'double-leg-takedown' || move?.id === 'basic-tackle')
    && move.category === 'takedown' && startsFrom(move, 'standing');
}

export function canExecuteArenaMove(move, current, actorSide, opposingMove) {
  if (!SIDES.has(actorSide) || !parsePosition(typeof current === "string" ? current : current?.position)) return false;
  const position = getPositionForSide(current, actorSide);
  return (startsFrom(move, position) || isStandUpCounter(move, position, opposingMove))
    && isArenaCounterApplicable(move, current, opposingMove, actorSide);
}

/** Counter techniques need their actual threat, not merely a compatible stance. */
export function isArenaCounterApplicable(move, current, opposingMove, actorSide = "fighter") {
  const counter = move?.id;
  if (!["haymaker-defense", "guillotine-defense", "standing-headlock-defense"].includes(counter)) return true;
  if (!SIDES.has(actorSide)) return false;
  if (!move.starts?.includes(getPositionForSide(current, actorSide))) return false;
  // The standing headlock is part of this lesson's setup. It can also start
  // in the hold itself without requiring a separate attack from the rival.
  if (counter === "standing-headlock-defense") return true;
  if (!opposingMove) return false;
  const opposingPosition = getPositionForSide(current, otherArenaSide(actorSide));
  if (Array.isArray(opposingMove.starts) && !opposingMove.starts.includes(opposingPosition)) return false;
  if (counter === "haymaker-defense") return opposingMove.id === "basic-punch" && opposingMove.category === "strike";
  return opposingMove.id === "guillotine-choke" && opposingMove.isSubmission === true;
}

// Look up the ending in the performing fighter's role, before the exchange.
// Only the chart and the winning replay need a role-specific move object.
// Keep the catalog objects shared for unlock and opponent checks.
export function arenaEndFrom(move, from) {
  return move?.arenaEndsByStart?.[from] ?? move?.arenaEnd;
}

export function moveAtStart(move, from) {
  const end = arenaEndFrom(move, from);
  return end === move.arenaEnd ? move : { ...move, arenaEnd: end };
}

/**
 * Resolve the successful technique only, never the selected/losing technique.
 * Failed attempts and unknown endpoints keep the last settled scene. Without an
 * override, strikes and grounded submissions keep the current roles.
 */
export function resolveArenaOutcome(current, winnerMove, actorSide = "fighter", { successful = true, opposingMove = null } = {}) {
  const before = normalizeArenaState(current);
  if (!successful || !winnerMove || !SIDES.has(actorSide)) return before;
  if (!canExecuteArenaMove(winnerMove, current, actorSide, opposingMove)) return before;
  // An explicit role is exact, even for a takedown ending underneath. Only
  // use the lesson's category rules when the admin selected its default.
  const end = arenaEndFrom(winnerMove, getPositionForSide(before, actorSide));
  if (end !== undefined) {
    return parsePosition(end) ? createArenaState(end, actorSide) : before;
  }
  const destination = parsePosition(winnerMove.endsIn);
  if (!destination || winnerMove.category === "strike") return before;
  const from = parsePosition(before.position);
  if (winnerMove.isSubmission || winnerMove.category === "submission") {
    if (!NEUTRAL.has(from.family)) return before;
    // A listed standing-to-ground finish can bring the actor underneath, but a
    // generic submission label must not silently grant top position.
    if (destination.family === "guard" && destination.role === "bottom") {
      return createArenaState(winnerMove.endsIn, actorSide);
    }
    return NEUTRAL.has(destination.family) ? createArenaState(winnerMove.endsIn, actorSide) : before;
  }
  if (winnerMove.category === "takedown" || winnerMove.category === "sweep") {
    if (NEUTRAL.has(destination.family)) return before;
    return stateFromRoles(destination.family, actorSide, actorSide);
  }
  // Guard recovery remains bottom; a trap-and-roll explicitly ends on top.
  // Passes, transitions, and controls use the same actor-relative endpoint rule.
  return createArenaState(winnerMove.endsIn, actorSide);
}

const FAMILY_LABELS = {
  standing: ["Standing", "Standing"],
  kneeling: ["Kneeling start", "Kneeling start"],
  clinch: ["Clinch", "Clinch"],
  scramble: ["Scramble", "Scramble"],
  guard: ["Top in guard", "Guard from bottom"],
  "open-guard": ["Standing over guard", "Open guard, opponent standing"],
  "guard-side": ["Facing a back-take setup", "Bottom side position — back-take setup"],
  "rear-clinch": ["Rear clinch control", "Defending rear clinch"],
  "standing-headlock": ["Standing headlock control", "Defending a standing headlock"],
  "half-guard": ["Top half guard", "Bottom half guard"],
  side: ["Top side control", "Under side control"],
  mount: ["Top mount", "Under mount"],
  back: ["Back control", "Defending back control"],
  turtle: ["Turtle control", "Defending from turtle"],
  headlock: ["Headlock control", "Defending headlock"],
};

export function getArenaPositionLabel(current, viewerSide = "fighter") {
  const parsed = parsePosition(getPositionForSide(current, viewerSide));
  return FAMILY_LABELS[parsed.family][parsed.role === "bottom" ? 1 : 0];
}

/** Asset lead is the physical top player, or the controller in a back-control scene. */
export function getArenaSnapshot(current) {
  const state = normalizeArenaState(current);
  const { family } = parsePosition(state.position);
  const keys = {
    standing: "standing", clinch: "standing", kneeling: "kneeling",
    "rear-clinch": "standing", "standing-headlock": "standing",
    "open-guard": "guard", "guard-side": "guard",
    scramble: "kneeling", guard: "guard", "half-guard": "half-guard",
    side: "side-control", mount: "mount", back: "back-control", turtle: "turtle", headlock: "side-control",
  };
  const key = keys[family];
  return {
    key,
    family,
    src: `/assets/arena/${key}.png`,
    topSide: state.topSide,
    controlSide: state.controlSide,
    leadSide: state.controlSide ?? state.topSide ?? "fighter",
    label: getArenaPositionLabel(state),
    // The library depicts settled positional outcomes, not each individual technique.
    representative: true,
    exactPositionAvailable: !["rear-clinch", "standing-headlock", "open-guard", "guard-side"].includes(family),
  };
}
