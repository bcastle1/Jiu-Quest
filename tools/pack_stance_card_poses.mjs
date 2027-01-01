import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import stanceAssets from '../src/unreal/stanceAssets.json' with { type: 'json' };

// One frame per card, in manifest order. Each bone has a 3x4 Float32 matrix.
const frameBytes = 67 * 12 * Float32Array.BYTES_PER_ELEMENT;
const poses = Object.keys(stanceAssets.cards).map((id) => {
  const path = new URL(`../public/assets/study-cast/${stanceAssets.files[id]}`, import.meta.url);
  const track = gunzipSync(readFileSync(path));
  if (!track.length || track.length % frameBytes) throw new Error(`Invalid stance track for ${id}`);
  return track.subarray(0, frameBytes);
});
writeFileSync(new URL('../src/assets/stance-card-poses.bin', import.meta.url), Buffer.concat(poses));
