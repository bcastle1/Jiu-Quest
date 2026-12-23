import faces from './feminineBodyFaces.json' with { type: 'json' };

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

// Fit the assembled layers once, keeping the lapels, emblem and belt aligned.
// The red channel spans 8% of the image width (72 pixels). Green stays
// neutral so the belt height and the fall of the two tails stay unchanged.
function makeTorsoField(fitted) {
  const gradients = frontTorsoControls(fitted).map(([x, y, rx, ry, offset], i) => {
    const red = Math.round(127.5 + offset * 255 / 72);
    return `<radialGradient id="g${i}">
      <stop stop-color="rgb(${red},128,0)" offset="0.13"/>
      <stop stop-color="rgb(${red},128,0)" offset="0.4" stop-opacity=".78"/>
      <stop stop-color="rgb(${red},128,0)" offset="0.8" stop-opacity=".13"/>
      <stop stop-color="rgb(${red},128,0)" offset="1" stop-opacity="0"/>
    </radialGradient><ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="url(#g${i})"/>`;
  });
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 1760" preserveAspectRatio="none">
    <rect width="900" height="1760" fill="rgb(128,128,0)"/>${gradients.join('')}</svg>`);
}

const fields = new Map();
export function frontTorsoField(fitted) {
  if (!fields.has(fitted)) fields.set(fitted, makeTorsoField(fitted));
  return fields.get(fitted);
}
