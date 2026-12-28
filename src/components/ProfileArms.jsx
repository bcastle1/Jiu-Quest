import { useLayoutEffect, useRef } from 'react';
import { portraitSkin, tintPortraitSkin } from '../unreal/portraitSkin.js';

// Take a midtone from the original wrist before the new pose covers it.
// This includes the native pigmentation of every preset and its skin swatch.
function handColor(ctx, base, transform) {
  const size = 19;
  ctx.drawImage(base, 694, 853, size, size, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  tintPortraitSkin(data, transform);
  const rgb = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) rgb[c] += data[i + c];
  }
  return rgb.map(value => value / (size * size));
}

// The lossless pose passes store jacket light, hand light and skin highlights
// in RGB. Alpha leaves the original lapels, belt knot and trousers in view.
export default function ProfileArms({ pose: { arms, base }, fighter, jacket }) {
  const ref = useRef(null);
  const transform = portraitSkin(fighter, true);
  useLayoutEffect(() => {
    const ctx = ref.current.getContext('2d', { willReadFrequently: true });
    const skin = handColor(ctx, base, transform);
    const cloth = jacket.slice(1).match(/../g).map(hex => parseInt(hex, 16));
    const { width, height } = ref.current;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(arms, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height);
    const data = pixels.data;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const sleeve = data[i] / 255;
      const hand = data[i + 1] / 180;
      const highlight = data[i + 2];
      for (let c = 0; c < 3; c++) {
        data[i + c] = sleeve * cloth[c] + hand * skin[c] + highlight;
      }
    }
    ctx.putImageData(pixels, 0, 0);
  }, [arms, base, jacket, transform]);
  return <canvas ref={ref} width="900" height="740" className="athlete-profile-arms" data-layer="arms" aria-hidden="true" />;
}
