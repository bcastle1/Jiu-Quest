// Run with node tools/test_study_belt_panels.mjs (requires FFmpeg).
// Test the deployed fallback media independently of WebGL and player rank.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pairedStudies } from '../src/data/rotoEdge.js';

// A visible purple belt end in each registered 1280 × 720 shot. The
// panel should be black while nearby cloth keeps the original belt dye.
const probes = [
  ['double-leg-takedown', 'fighter', 0, 491, 349],
  ['double-ankle-sweep', 'fighter', 119, 679, 336],
  ['double-ankle-sweep', 'opponent', 25, 619, 304],
  ['elevator-sweep', 'fighter', 118, 603, 323],
  ['kimura-guard', 'opponent', 29, 604, 289],
  ['rear-takedown', 'fighter', 99, 591, 425],
  ['straight-armlock-mount', 'fighter', 194, 691, 329],
  ['straight-armlock-mount', 'opponent', 184, 573, 451],
];

for (const [slug, role, frame, x, y] of probes) {
  const { fps, frames } = pairedStudies.find(row => row.slug === slug).takes.find(take => take.performerSide === role);
  assert.ok(frame < frames);
  for (const ext of frame ? ['mp4'] : ['mp4', 'webp']) {
    const name = slug + '-' + role + '.' + ext;
    const file = fileURLToPath(new URL('../public/assets/unreal-studies/' + name, import.meta.url));
    const seek = frame ? ['-ss', String(frame / fps)] : [];
    const rgb = execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', ...seek, '-i', file, '-frames:v', '1',
      '-vf', `crop=120:120:${x - 60}:${y - 60}:exact=1`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
    ], { windowsHide: true });
    assert.equal(rgb.length, 120 * 120 * 3, name);
    let black = 0, purple = 0;
    for (let j = 0; j < 120; j++) for (let i = 0; i < 120; i++) {
      const k = (j * 120 + i) * 3;
      const r = rgb[k], g = rgb[k + 1], b = rgb[k + 2];
      if (Math.abs(i - 60) <= 1 && Math.abs(j - 60) <= 1 && Math.max(r, g, b) < 65) black++;
      if (b > r + 20 && r > g + 18 && b > 105) purple++;
    }
    assert.ok(black >= 7 && purple >= 12, `${name} frame ${frame}: ${black} black and ${purple} purple pixels`);
  }
}
