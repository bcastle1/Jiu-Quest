import films from './filmCrowns.json' with { type:'json' };

// The two layers follow roster order even when the opponent performs the move.
// Fetch only a selected bald fighter's layer, and only on the film fallback.
export function filmCrownUrls(clip, shaved) {
  const name = clip.skinTrack?.name.slice('study-'.length);
  const film = films[name];
  if (!film || !shaved) return [];
  return film.layers.flatMap((id, side) => shaved & (1 << side)
    ? ['/assets/film-crowns/' + name + '-' + id + '.bin'] : []);
}

// WebP stores an exact alpha channel. Each nonzero label identifies the
// visible skin, including a hand revealed behind hair, or untouched scenery.
// Apply the same curves as the rest of the film, exactly once per pixel.
export function tintCrownPixels(data, curves) {
  for (let i = 0; i < data.length; i += 4) {
    const label = data[i+3];
    if (!label) continue;
    const code = (255-label) / 24;
    const curve = curves[code >> 1];
    if (curve) {
      data[i] = curve[0][data[i]];
      data[i+1] = curve[1][data[i+1]];
      data[i+2] = curve[2][data[i+2]];
    }
    data[i+3] = code & 1 ? 128 : 255;
  }
}

async function loadLayer(url, frames, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error('Missing film layer');
  const buffer = await response.arrayBuffer();
  const table = new DataView(buffer, 0, frames*12);
  const webp = new Blob([new Uint8Array(buffer, frames*12)], {type:'image/webp'});
  const image = new Image();
  image.src = URL.createObjectURL(webp);
  try { await image.decode(); }
  finally { URL.revokeObjectURL(image.src); }
  if (signal.aborted) return null;
  return Array.from({ length:frames }, (_, f) => {
    const at = i => table.getUint16(f*12+i*2, true);
    const x = at(0), y = at(1), w = at(2), h = at(3), u = at(4), v = at(5);
    if (u+w > image.width || v+h > image.height) throw Error('Mismatched film layer');
    return w && h ? {image,x,y,w,h,u,v} : null;
  });
}

export async function loadFilmCrowns(clip, shaved, curves, signal) {
  const layers = (await Promise.all(filmCrownUrls(clip, shaved).map(url =>
    loadLayer(url, clip.frames, signal).catch(() => null)))).filter(Boolean);
  if (!layers.length) return null;
  const tile = document.createElement('canvas');
  const visible = layers.flat().filter(Boolean);
  tile.width = Math.max(1, ...visible.map(r => r.w));
  tile.height = Math.max(1, ...visible.map(r => r.h));
  const reader = tile.getContext('2d', { willReadFrequently:true });
  if (!reader) return null;
  return (ctx, frame) => {
    for (const layer of layers) {
      const rect = layer[frame];
      if (!rect) continue;
      const {image,x,y,w,h,u,v} = rect;
      reader.clearRect(0,0,w,h);
      reader.drawImage(image,u,v,w,h,0,0,w,h);
      const region = reader.getImageData(0,0,w,h);
      tintCrownPixels(region.data, curves);
      reader.putImageData(region,0,0);
      ctx.drawImage(tile,0,0,w,h,x,y,w,h);
    }
  };
}
