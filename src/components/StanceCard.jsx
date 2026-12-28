import { BELTS } from '../data/curriculum.js';
import { clampStripes, MAX_STRIPES } from '../beltProgress.js';
import { findStance } from '../unreal/stances.js';
import regions from '../assets/stance-ranks/regions.json' with { type: 'json' };
import './StanceCard.css';

// The card itself carries the empty black rank panel. Overlay just the cloth
// and tape visible from this camera, even when the device has no 3D renderer.
export default function StanceCard({ stance, src, rank, loading }) {
  const { id, width, height } = findStance(stance);
  const [x, y, w, h] = regions[id];
  const row = Math.max(0, BELTS.indexOf(rank?.belt));
  const stripes = clampStripes(rank?.stripes);
  const sheet = new URL(`../assets/stance-ranks/${id}.png`, import.meta.url).href;
  return (
    <span className="stance-card-art" aria-hidden="true" data-belt={rank && BELTS[row]} data-stripes={rank && stripes}>
      <img src={src} alt="" width={width} height={height} loading={loading} decoding="async" />
      {rank && (
        <svg viewBox={`0 0 ${width} ${height}`}>
          <svg x={x} y={y} width={w} height={h} viewBox={`${stripes * w} ${row * h} ${w} ${h}`} overflow="hidden">
            <image href={sheet} width={w * (MAX_STRIPES + 1)} height={h * BELTS.length} />
          </svg>
        </svg>
      )}
    </span>
  );
}
