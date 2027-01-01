import { useEffect, useRef } from 'react';
import { BELTS } from '../data/curriculum.js';
import { clampStripes } from '../beltProgress.js';
import { findStance } from '../unreal/stances.js';
import regions from '../assets/stance-ranks/regions.json' with { type: 'json' };
import './StanceCard.css';

// Composite at the camera's resolution. Scaling the two layers separately
// blends the old black belt into the edges of the selected cloth and tape.
export default function StanceCard({ stance, src, rank, loading, portrait }) {
  const { id, width, height } = findStance(stance);
  const row = Math.max(0, BELTS.indexOf(rank?.belt));
  const stripes = clampStripes(rank?.stripes);
  const sheet = new URL(`../assets/stance-ranks/${id}.png`, import.meta.url).href;
  const picture = useRef(null);
  const art = useRef(null);
  const ranked = Boolean(rank);

  useEffect(() => {
    const base = picture.current, overlay = art.current;
    if (!overlay) return;
    let active = true, url;
    const atlas = new Image();
    atlas.src = sheet;
    Promise.all([base.decode(), atlas.decode()]).then(() => {
      if (!active) return;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      const [x, y, w, h] = regions[id];
      ctx.drawImage(base, 0, 0);
      ctx.drawImage(atlas, stripes * w, row * h, w, h, x, y, w, h);
      // Let the browser downsample the finished image just like the WebP.
      // A CSS-shrunk canvas can alias the narrow stripes on small cards.
      canvas.toBlob(blob => {
        if (!active || !blob) return;
        url = URL.createObjectURL(blob);
        overlay.style.backgroundImage = `url("${url}")`;
      });
    }).catch(() => { /* Leave the original stance picture visible. */ });
    return () => {
      active = false;
      overlay.style.backgroundImage = '';
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, src, width, height, sheet, row, stripes, ranked]);

  return (
    <span className="stance-card-art" aria-hidden="true" data-belt={rank && BELTS[row]} data-stripes={rank && stripes}>
      <img ref={picture} src={src} alt="" width={width} height={height} loading={loading} decoding="async" />
      {ranked && <span className="stance-card-rank" ref={art} />}
      {portrait && <span className="stance-card-portrait" style={{ backgroundImage: `url("${portrait}")` }} />}
    </span>
  );
}
