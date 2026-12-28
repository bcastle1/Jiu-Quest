import faces from './feminineBodyFaces.json' with { type: 'json' };
import { shavedCrownField } from './shavedCrown.js';

export const hasFeminineBody = (faceId) => faces.includes(faceId);

// The 900 × 1760 front camera sees the two sleeves at different angles.
// Place the shoulder and belt controls on their visible seams. Each control
// samples horizontally in the opposite direction to the intended movement.
function frontTorsoControls(fitted) {
  // [center x, center y, horizontal radius, vertical radius, source offset]
  return fitted ? [
    [252, 402, 158, 171, 14], [672, 408, 125, 172, -14],
    [302, 701, 137, 171, -25], [604, 698, 151, 183, 25],
  ] : [
    [227, 404, 151, 173, 20], [699, 414, 135, 168, -20],
    [289, 700, 143, 180, -32], [611, 700, 159, 188, 32],
  ];
}

// Both front bodies share the same trousers below the hands. The far leg
// bends more at the knee. The near leg needs more room taken out of the calf.
// Return to the original seams above the cuffs to keep the ankles and feet fixed.
const trouserControls = [
  [221, 1208, 84, 184, -10], [376, 1222, 79, 187, 9],
  [220, 1330, 85, 106, -6], [360, 1335, 75, 95, 6],
  [220, 1526, 65, 45, -6], [351, 1526, 56, 44, 5],
  [497, 1234, 71, 208, -7], [640, 1249, 74, 218, 8],
  [521, 1468, 86, 171, -12], [662, 1460, 82, 175, 13],
];

// Fit the assembled layers once, keeping the lapels, emblem and belt aligned.
// The red channel spans 8% of the image width (72 pixels). Green stays
// neutral so the belt height and the fall of the two tails stay unchanged.
function makeGiField(controls, crown) {
  const gradients = controls.map(([x, y, rx, ry, offset], i) => {
    const red = Math.round(127.5 + offset * 255 / 72);
    return `<radialGradient id="g${i}">
      <stop stop-color="rgb(${red},128,0)" offset="0.13"/>
      <stop stop-color="rgb(${red},128,0)" offset="0.4" stop-opacity=".78"/>
      <stop stop-color="rgb(${red},128,0)" offset="0.8" stop-opacity=".13"/>
      <stop stop-color="rgb(${red},128,0)" offset="1" stop-opacity="0"/>
    </radialGradient><ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="url(#g${i})"/>`;
  });
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 1760" preserveAspectRatio="none">
    <rect width="900" height="1760" fill="rgb(128,128,0)"/>${gradients.join('')}${crown ? shavedCrownField(crown) : ''}</svg>`);
}

const fields = new Map();
export function frontGiField(fitted, handsOnHips = false, crown = null) {
  // The bent sleeves already follow the waist. Keep the fingers fixed over the belt.
  const key = `${handsOnHips ? 'trousers' : fitted}/${crown}`;
  if (!fields.has(key)) {
    const controls = handsOnHips ? trouserControls : [...frontTorsoControls(fitted), ...trouserControls];
    fields.set(key, makeGiField(controls, crown));
  }
  return fields.get(key);
}
