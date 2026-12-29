import { clampStripes } from '../beltProgress.js';
import { safeHexColor } from './athlete.js';

// Center of the panel's top edge, angle and width on the 1620 × 1080
// reference passes. The front camera cannot see the lead athlete's tails.
const tails = {
  '/assets/unreal-positions/standing/lead-belt.webp': [479, 574, -40, 26],
  '/assets/unreal-positions/standing/other-belt.webp': [1120, 574, -30, 36],
  '/assets/unreal-positions/standing-front/other-belt.webp': [983, 578, -23, 26],
};

// Legacy moving stances deform these same 1620 × 1080 lighting passes.
// Place tape before the body is posed so it moves with the belt. Each
// pair gives the lead and partner marks, with a scale for foreshortening.
const partnerSide = [1086, 598, -21, 14, .65];
const partnerFront = [997, 576, -22, 26, .78];
const poses = {
  'stance-boxing-fighter-front-front': [[634, 580, -21, 18, .87], partnerFront],
  'stance-boxing-fighter-side-side': [[559, 605, -9, 31, .91], partnerSide],
  'stance-karate-fighter-side-side': [[489, 649, 2, 32], partnerSide],
  'stance-muay-thai-fighter-front-front': [[654, 643, -13, 24, .86], partnerFront],
  'stance-muay-thai-fighter-side-side': [[544, 597, -5, 34, .88], partnerSide],
  'stance-sambo-fighter-front-front': [[665, 699, 5, 16], [976, 572, -22, 26, .79]],
  'stance-sambo-fighter-side-side': [[554, 673, 22, 28], partnerSide],
  'stance-sambo-opponent-side-side': [[523, 572, -43, 22, .86], [1049, 668, -37, 36]],
  'standing-stance-opponent-front-front': [[562, 671, 12, 16], [974, 601, -25, 30, .8]],
  'standing-stance-opponent-side-side': [[575, 635, -34, 26], [1050, 659, -20, 19, .9]],
};

// Both the CSS and canvas compositors multiply this tint by the original
// belt lighting pass. Paint past the longest tip, even when the last
// stripe is foreshortened. The pass trims the pigment to the actual hem.
export function standingBeltTint(tint, leadStripes, otherStripes) {
  if (tint.name !== 'leadBelt' && tint.name !== 'otherBelt') return null;
  const lead = tint.name === 'leadBelt';
  const pose = tint.url.match(/^\/assets\/stance-motion\/(.+)-(?:lead|other)-belt-[a-f0-9]+\.webp$/)?.[1];
  const tail = tails[tint.url] ?? poses[pose]?.[lead ? 0 : 1];
  if (!tail) return null;
  const [x, y, angle, width, scale = 1] = tail;
  const count = clampStripes(lead ? leadStripes : otherStripes);
  const tapes = Array.from({ length: count }, (_, i) =>
    `<rect width="${width}" height="6" y="${4 + i * 10}" fill="#f5e8d5"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1620" height="1080" preserveAspectRatio="none" viewBox="0 0 1620 1080">
    <rect width="1620" height="1080" fill="${safeHexColor(tint.color)}"/>
    <g transform="translate(${x} ${y}) rotate(${angle}) scale(1 ${scale}) translate(${-width / 2} 0)">
      <rect width="${width}" height="96" fill="#121212"/>${tapes}
    </g></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
