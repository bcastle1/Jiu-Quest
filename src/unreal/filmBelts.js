import { beltColors } from '../data/curriculum.js';
import films from './filmBelts.json' with { type: 'json' };

// These are sparse runs of the visible fabric in the registered camera,
// baked by tools/render_study_belts.mjs. Occluded cloth is absent. The high
// bit selects the person in roster order, even when the rival performs the
// technique. The next five bits store the light level or a tape number and
// the last two store subpixel coverage.
export function filmBeltUrl(clip, registeredName) {
  const name = clip.skinTrack?.name.slice('study-'.length) ?? registeredName;
  const record = films[name];
  if (record?.sha256 && record.sha256 !== clip.sha256) return null;
  return record && `/assets/film-belts/${name}-${record.digest}.gz.bin`;
}

function palette({ belt, stripes }) {
  const hex = beltColors[belt] ?? beltColors.white;
  const base = [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
  return Array.from({ length:32 }, (_, code) => {
    if (code >= 28) return code - 27 <= stripes ? [248, 244, 233] : [16, 18, 22];
    const light = (44 + 6 * code) / 153;
    return base.map(channel => Math.min(255, Math.round(channel * light)));
  });
}

export function filmBeltPainter(bytes, frames, fighterRank, opponentRank) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const table = [...palette(fighterRank), ...palette(opponentRank)];
  const offset = frame => view.getUint32(frame * 4, true);
  if (offset(0) !== (frames + 1) * 4 || offset(frames) !== bytes.length) throw Error('Belt frames do not match the film');
  // Only read the part of the frame both belts occupy. Unused tape slots
  // restore the black panel even in older recordings with baked-in stripes.
  return (ctx, frame) => {
    if (frame < 0 || frame >= frames) return;
    const start = offset(frame), end = offset(frame + 1);
    if (start === end) return;
    let left = ctx.canvas.width, right = 0, top = ctx.canvas.height, bottom = 0;
    for (let i = start; i < end;) {
      const x = view.getUint16(i, true), y = view.getUint16(i + 2, true), count = view.getUint16(i + 4, true);
      left = Math.min(left, x); right = Math.max(right, x + count);
      top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
      i += count + 6;
    }
    const region = ctx.getImageData(left, top, right - left, bottom - top);
    const { data, width } = region;
    for (let i = start; i < end;) {
      const x = view.getUint16(i, true), y = view.getUint16(i + 2, true), count = view.getUint16(i + 4, true);
      let p = 4 * ((y - top) * width + x - left);
      i += 6;
      for (let j = 0; j < count; j++, p += 4) {
        const sample = bytes[i++];
        const rgb = table[sample >> 2];
        const coverage = ((sample & 3) + 1) / 4;
        for (let c = 0; c < 3; c++) data[p+c] += (rgb[c] - data[p+c]) * coverage;
      }
    }
    ctx.putImageData(region, left, top);
  };
}

export async function loadFilmBelts(clip, fighterRank, opponentRank, signal, registeredName) {
  const path = filmBeltUrl(clip, registeredName);
  if (!path) return null;
  const response = await fetch(path, { signal });
  if (!response.ok || !response.body) throw Error('Belt registration unavailable');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return filmBeltPainter(bytes, clip.frames, fighterRank, opponentRank);
}
