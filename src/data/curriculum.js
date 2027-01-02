import { pairedStudies, hasRotoEdgeAnimation } from './rotoEdge.js';
import { blueBeltGuide } from './blueBeltGuide.js';
import { blueBeltMetadata, blueBeltPositionGroups } from './blueBeltPositions.js';
export { blueBeltPositionGroups } from './blueBeltPositions.js';

export const BELTS = ["white", "blue", "purple", "brown", "black"];

export const beltLabels = {
  white: "White Belt",
  blue: "Blue Belt",
  purple: "Purple Belt",
  brown: "Brown Belt",
  black: "Black Belt",
};

export const beltColors = {
  white: "#f8fbff",
  blue: "#2368ff",
  purple: "#8b3ffc",
  brown: "#8b5a32",
  black: "#08090d",
};

export const positions = [
  "standing",
  "kneeling",
  "clinch",
  "rear-clinch",
  "rear-clinch-defending",
  "standing-headlock",
  "standing-headlock-top",
  "open-guard-top",
  "open-guard-bottom",
  "guard-side-top",
  "guard-side-bottom",
  "mount-top",
  "mount-bottom",
  "guard-top",
  "guard-bottom",
  "side-top",
  "side-bottom",
  "back-control",
  "headlock",
  "scramble",
];

export const positionLabels = {
  standing: "Standing Range",
  kneeling: "Combat Base",
  clinch: "Clinch",
  "rear-clinch": "Rear Clinch Control",
  "rear-clinch-defending": "Defending Rear Clinch",
  "standing-headlock": "Defending Standing Headlock",
  "standing-headlock-top": "Standing Headlock Control",
  "open-guard-top": "Standing Over Open Guard",
  "open-guard-bottom": "Open Guard From Bottom",
  "guard-side-top": "Facing a Back-Take Setup",
  "guard-side-bottom": "Bottom Side Back-Take Setup",
  "mount-top": "Top Mount",
  "mount-bottom": "Bottom Mount",
  "guard-top": "Top Guard",
  "guard-bottom": "Closed Guard",
  "side-top": "Top Side Mount",
  "side-bottom": "Bottom Side Mount",
  "back-control": "Back Control",
  headlock: "Headlock Trap",
  scramble: "Scramble",
  "half-guard-top": "Top Half Guard",
  "half-guard-bottom": "Bottom Half Guard",
  "turtle-top": "Top Turtle",
  "turtle-bottom": "Bottom Turtle",
  "headlock-top": "Headlock Control",
  "back-defending": "Defending Back Control",
};

const punchSteps = [
  { runs: [{ text: 'Clench your fist', bold: true }] },
  { runs: [
    { text: 'Throw your right hand at the ribs, ' },
    { text: 'punching through your target', bold: true },
    { text: ' by aiming a few inches past it.' },
  ] },
];

const kickSteps = [
  { runs: [{ text: 'Raise your right knee', bold: true }] },
  { runs: [
    { text: 'Swing your right leg low, ' },
    { text: 'aiming at the lead shin', bold: true },
    { text: ', then return to guard.' },
  ] },
];

const strikeDescription = "Three landed strikes from standing knock your opponent down into open guard. Standing takedowns can earn a bonus against punches and kicks.";

export const starterMoves = [
  {
    id: 'protect-position', name: 'Protect Your Position', belt: 'white',
    lesson: 'Grappling Fundamentals', category: 'defense', type: 'basic', phase: 'Protect',
    starts: [...positions, 'back-defending', 'half-guard-top', 'half-guard-bottom', 'turtle-top', 'turtle-bottom', 'headlock-top'],
    good: [], poor: [], endsIn: null, weight: 32, isSubmission: false,
    steps: ['Protect your neck', 'Keep your elbows close', 'Maintain a stable base'],
    scenario: 'Protect yourself while looking for a trained escape or transition.',
    description: 'A position-preserving defense available everywhere. It does not reverse or advance position.',
  },
  {
    id: "basic-punch",
    name: "Straight Punch",
    belt: "white",
    lesson: "Basic Strike",
    category: "strike",
    type: "basic",
    phase: "Range Finder",
    starts: ["standing"],
    good: ["standing"],
    poor: ["guard-bottom", "mount-bottom", "back-control"],
    endsIn: "standing",
    weight: 72,
    isSubmission: false,
    stepDetails: punchSteps,
    steps: punchSteps.map(step => step.runs.map(run => run.text).join('')),
    scenario: "Keep your left hand up and land a right to the ribs.",
    description: strikeDescription,
  },
  {
    id: "basic-kick",
    name: "Low Kick",
    belt: "white",
    lesson: "Basic Strike",
    category: "strike",
    type: "basic",
    phase: "Range Finder",
    starts: ["standing"],
    good: ["standing"],
    poor: ["clinch", "guard-bottom", "mount-bottom", "side-bottom"],
    endsIn: "standing",
    weight: 72,
    isSubmission: false,
    stepDetails: kickSteps,
    steps: kickSteps.map(step => step.runs.map(run => run.text).join('')),
    scenario: "Keep your hands up as you arc your right leg toward your opponent’s lead shin.",
    description: strikeDescription,
  },
  {
    id: "basic-tackle",
    name: "Mat Tackle",
    belt: "white",
    lesson: "Basic Entry",
    category: "takedown",
    type: "basic",
    phase: "Close The Distance",
    starts: ["standing", "kneeling"],
    good: ["standing", "kneeling"],
    poor: ["guard-bottom", "mount-bottom", "side-bottom", "back-control"],
    endsIn: "guard-top",
    weight: 42,
    isSubmission: false,
    steps: ["Step into range", "Grab the opponent", "Force the opponent to the ground"],
    scenario: "A simple way to reach the mat, outclassed by clean takedown technique.",
    description: "Rough pressure can work on a beginner, but sharper takedowns score higher in the Academy.",
  },
];

const phases = {
  submission: 'Finish', escape: 'Escape', takedown: 'Takedown', sweep: 'Sweep', transition: 'Transition',
  control: 'Control', defense: 'Defend', pass: 'Pass', strike: 'Strike',
};

function scoredTechnique(technique, [id, startingPositionId, category, positions, endsIn, weight, arenaSetupFrom], belt = 'blue') {
  const starts = arenaSetupFrom ? [...positions, arenaSetupFrom] : positions;
  const startingPosition = blueBeltPositionGroups.find(group => group.id === startingPositionId)?.label ?? positionLabels[startingPositionId];
  return {
    ...technique, id, belt, type: belt === 'blue' ? 'technical' : 'advanced', category,
    startingPositionId, startingPosition, starts, good: [...starts], poor: [],
    ...(arenaSetupFrom && { arenaSetupFrom }),
    endsIn, weight, isSubmission: category === 'submission',
    phase: phases[category],
    description: technique.description ?? '',
    steps: technique.stepDetails.map((step) => step.runs.map((run) => run.text).join('')),
  };
}

const advanced = [
  {
    id: "purple-omoplata",
    name: "Omoplata Chain",
    belt: "purple",
    category: "submission",
    type: "advanced",
    phase: "Finish",
    starts: ["guard-bottom"],
    good: ["guard-bottom"],
    poor: ["standing", "mount-bottom", "side-bottom"],
    endsIn: "guard-bottom",
    weight: 88,
    isSubmission: true,
    steps: ["Control sleeve and angle out", "Kick the leg over the shoulder", "Flatten posture", "Sit up to control the waist", "Rotate the shoulder for the finish"],
    scenario: "From guard, you control one arm and turn to attack the shoulder.",
    description: "A shoulder lock from guard with sweep options.",
  },
  {
    id: "purple-darce",
    name: "D'Arce Choke",
    belt: "purple",
    category: "submission",
    type: "advanced",
    phase: "Finish",
    starts: ["side-top", "scramble"],
    good: ["side-top", "scramble"],
    poor: ["standing", "guard-bottom", "mount-bottom"],
    endsIn: "side-top",
    weight: 87,
    isSubmission: true,
    steps: ["Thread the arm under the neck", "Reach across to the far bicep", "Sprawl hips heavy", "Walk toward the trapped shoulder", "Squeeze with chest pressure"],
    scenario: "A technique for front-headlock scrambles and side pressure.",
    description: "An arm triangle from the front headlock.",
  },
  {
    id: "purple-x-guard-sweep",
    name: "X-Guard Sweep",
    belt: "purple",
    category: "sweep",
    type: "advanced",
    phase: "Dominant Position",
    starts: ["open-guard-bottom"],
    good: ["open-guard-bottom"],
    poor: ["mount-bottom", "side-bottom", "back-control"],
    endsIn: "guard-top",
    weight: 82,
    isSubmission: false,
    steps: ["Enter under the hips", "Set crossed hooks on one leg", "Control the ankle", "Extend to off-balance", "Stand into top position"],
    scenario: "A sweep when the opponent stands tall over open guard.",
    description: "Open-guard elevation and ankle control.",
  },
  {
    id: "brown-pressure-pass",
    name: "Over-Under Pressure Pass",
    belt: "brown",
    category: "pass",
    type: "advanced",
    phase: "Dominant Position",
    starts: ["guard-top"],
    good: ["guard-top"],
    poor: ["standing", "mount-bottom", "back-control"],
    endsIn: "side-top",
    weight: 86,
    isSubmission: false,
    steps: ["Win one underhook on the leg", "Pin the opposite thigh", "Drive shoulder pressure low", "Walk hips around the guard", "Clear the knee line to side control"],
    scenario: "A pass for heavy top pressure against stubborn guard retention.",
    description: "Slow pressure that melts guard frames.",
  },
  {
    id: "brown-knee-cut",
    name: "Knee Cut Chain",
    belt: "brown",
    category: "pass",
    type: "advanced",
    phase: "Dominant Position",
    starts: ["half-guard-top"],
    good: ["half-guard-top"],
    poor: ["standing", "mount-bottom", "side-bottom"],
    endsIn: "side-top",
    weight: 84,
    isSubmission: false,
    steps: ["Split the guard with knee shield pressure", "Control the far sleeve or underhook", "Cut the knee across the thigh", "Flatten the hips", "Backstep or settle to side control"],
    scenario: "You have top position and control your opponent’s hips.",
    description: "Pass chains that turn half guard into side mount.",
  },
  {
    id: "brown-crucifix",
    name: "Crucifix Control",
    belt: "brown",
    category: "control",
    type: "advanced",
    phase: "Dominant Position",
    starts: ["turtle-top"],
    good: ["turtle-top"],
    poor: ["standing", "guard-bottom", "mount-bottom"],
    endsIn: "back-control",
    weight: 85,
    isSubmission: false,
    steps: ["Ride behind the shoulder", "Trap one arm with your legs", "Control the far wrist", "Flatten the opponent", "Open choke or armlock options"],
    scenario: "Your opponent is in turtle with one arm exposed.",
    description: "Trap an arm while controlling your opponent from behind.",
  },
  {
    id: "black-berimbolo",
    name: "Berimbolo Back Take",
    belt: "black",
    category: "transition",
    type: "advanced",
    phase: "Dominant Position",
    starts: ["open-guard-bottom"],
    good: ["open-guard-bottom"],
    poor: ["mount-bottom", "side-bottom", "standing"],
    endsIn: "back-control",
    weight: 88,
    isSubmission: false,
    steps: ["Invert under the hip line", "Control the far leg", "Spin beneath the center", "Expose the back", "Climb to hooks and seatbelt"],
    scenario: "An inversion from guard to take the back.",
    description: "Use the inversion to move behind your opponent.",
  },
  {
    id: "black-leg-drag",
    name: "Leg Drag System",
    belt: "black",
    category: "pass",
    type: "advanced",
    phase: "Dominant Position",
    starts: ["open-guard-top"],
    good: ["open-guard-top"],
    poor: ["mount-bottom", "side-bottom", "back-control"],
    endsIn: "side-top",
    weight: 89,
    isSubmission: false,
    steps: ["Redirect the legs across center", "Pin both knees to one side", "Chest-block the hip", "Circle behind the guard", "Stabilize side or back control"],
    scenario: "A pass chain when the guard player's legs can be dragged across center.",
    description: "Black-belt passing angles and control traps.",
  },
  {
    id: "black-bow-arrow",
    name: "Bow and Arrow Choke",
    belt: "black",
    category: "submission",
    type: "advanced",
    phase: "Finish",
    starts: ["back-control"],
    good: ["back-control"],
    poor: ["standing", "mount-bottom", "guard-top", "side-bottom"],
    endsIn: "back-control",
    weight: 92,
    isSubmission: true,
    steps: ["Secure back control", "Feed deep collar grip", "Control the far leg", "Angle your body away", "Extend the leg and pull the collar"],
    scenario: "A gi finish from mature back control.",
    description: "A collar choke from back control.",
  },
];

// The source guide has two headlock entries. Publish only the animated one,
// using the other entry's wording without shifting the guide's metadata.
const scissorsIndex = blueBeltMetadata.findIndex(([id]) => id === 'headlock-scissors-choke');
const scissorsChoke = blueBeltGuide.techniques[scissorsIndex];
const guide = blueBeltGuide.techniques.flatMap((source, index) => {
  if (index === scissorsIndex) return [];
  const metadata = blueBeltMetadata[index];
  const lesson = metadata[0] === 'headlock-escape-2'
    ? { ...source, name: scissorsChoke.name, stepDetails: scissorsChoke.stepDetails }
    : source;
  return [scoredTechnique(lesson, metadata)];
});
const knownIds = new Set([...starterMoves, ...guide, ...advanced].map(move => move.id));

function studyTechnique({ slug, title, technique }) {
  const requireField = (valid, field) => {
    if (!valid) throw new Error('Technique ' + slug + ' needs ' + field + ' in the animation registry');
  };
  requireField(technique, 'technique metadata for a new move');
  const { category, starts, endsIn, weight, scenario, description, steps, belt = 'blue', group = starts?.[0] } = technique;
  const text = value => typeof value === 'string' && value.trim().length > 0;
  requireField(text(title) && text(scenario) && (description === undefined || text(description)), 'a title and starting scenario');
  requireField(BELTS.includes(belt) && belt !== 'white', 'a supported technique belt');
  requireField(Object.hasOwn(phases, category), 'a scoring category');
  requireField(Number.isFinite(weight) && weight >= 1 && weight <= 100, 'a weight from 1 to 100');
  requireField(Array.isArray(starts) && starts.length && new Set(starts).size === starts.length
    && starts.every(position => Object.hasOwn(positionLabels, position)), 'valid starting positions');
  requireField(endsIn === null || Object.hasOwn(positionLabels, endsIn), 'a valid finish or null');
  requireField(blueBeltPositionGroups.some(item => item.id === group) || Object.hasOwn(positionLabels, group), 'a valid Training group');
  requireField(Array.isArray(steps) && steps.length >= 2, 'at least two ordered steps');
  const stepDetails = steps.map((step, index) => {
    const label = (index + 1) + '.';
    const parts = Array.isArray(step) ? step : [step];
    requireField(parts.length >= 1 && parts.length <= 2 && parts.every(text), 'text for step ' + label);
    return {
      label, labelRuns: [{ text: label, bold: false }], separator: ' ', separatorRuns: [{ text: ' ', bold: false }],
      runs: parts.map((text, part) => ({ text, bold: parts.length === 2 && part === 0 })),
    };
  });
  const move = scoredTechnique({ name: title, scenario, description, stepDetails }, [slug, group, category, starts, endsIn, weight], belt);
  requireField(new Set(move.steps.map(step => step.trim())).size === steps.length, 'unique step cards');
  return move;
}

const additions = [];
for (const study of pairedStudies) {
  if (!knownIds.has(study.slug)) additions.push(studyTechnique(study));
  else if (study.technique) throw new Error('Duplicate technique metadata for ' + study.slug);
}

// A paired film graduates an advanced preview without changing its saved identity.
const advancedMoves = advanced.map(move => {
  const preview = !hasRotoEdgeAnimation(move);
  const lesson = preview ? beltLabels[move.belt] + ' Shadow Preview' : positionLabels[move.starts[0]];
  return { ...move, preview, lesson };
});

export const moves = [...guide, ...additions, ...advancedMoves];
export const allMoves = [...starterMoves, ...moves];
// A path is named for the belt it earns. Temporary Admin visibility changes
// must not change anyone's rank. Only released lessons count, never previews.
export const promotionPaths = Object.fromEntries(BELTS.slice(1).map(belt => [
  belt, moves.filter(move => move.belt === belt && !move.preview && hasRotoEdgeAnimation(move)).map(move => move.id),
]));
// The standing player can enter or pass seated guard before learning a leg drag.
export const trainingStartPositions = [...new Set([
  ...moves.filter(move => !move.preview).flatMap(move => move.starts), 'open-guard-top',
])];

export const beltMoveCount = (belt) => moves.filter((move) => move.belt === belt && !move.preview).length;

export const previewMoveCount = (belt) => moves.filter((move) => move.belt === belt && move.preview).length;

export const lessons = [...new Set(moves.map((move) => move.startingPosition ?? move.lesson))];

