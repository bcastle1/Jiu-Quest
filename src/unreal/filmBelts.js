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

// A partly covered pixel already contains the recorded belt. Blending a
// replacement over it leaves a second, darker outline. The compressed films
// also share chroma across adjacent pixels, so a little of the original
// purple can lie just outside the cloth. Recover the clean side of the edge
// before doing the single coverage blend. Keep the recording's luminance
// outside the belt, including the folds and stitching of the gi.
// Allow up to four pixels around the filmed silhouette. This covers the
// narrow black tips between tape slots as well as codec chroma bleed.
const fringe = 4;
const reach = 3;
const pad = fringe + reach;
const luma = (data, i) => (77 * data[i] + 150 * data[i+1] + 29 * data[i+2]) / 256;
const purple = (data, i) => Math.min(data[i], data[i+2]) - data[i+1] >= 5;

function restoreEdges(region, mask, table) {
  const { data, width } = region;
  const height = data.length / (4 * width);
  for (let index = 0; index < mask.length; index++) {
    const sample = mask[index] - 1;
    const p = 4 * index;
    const exterior = sample < 0;
    if (sample === -1 || (!exterior && (sample & 3) === 3)) continue;

    const x = index % width, y = (index - x) / width;
    const light = luma(data, p);
    let background = -1, best = Infinity;
    let dye = sample >> 2, nearest = Infinity;
    for (let dy = Math.max(-reach, -y); dy <= Math.min(reach, height-1-y); dy++) {
      for (let dx = Math.max(-reach, -x); dx <= Math.min(reach, width-1-x); dx++) {
        const distance = dx*dx + dy*dy;
        if (!distance || distance > reach*reach) continue;
        const neighbor = index + dy * width + dx;
        const other = mask[neighbor] - 1;
        if (other >= 0) {
          // The edge's light sample also contains background. Prefer a
          // fully covered sample of the same person's cloth, never a tape.
          if (!exterior && distance < nearest && (other & 3) === 3 &&
              (other >> 7) === (sample >> 7) && (other & 127) < 112 && (sample & 127) < 112) {
            dye = other >> 2;
            nearest = distance;
          }
          continue;
        }
        const q = 4 * neighbor;
        if (other === -2 || distance >= best || purple(data, q)) continue;
        const score = distance + Math.abs(light - luma(data, q)) / 32;
        if (score < best) { best = score; background = q; }
      }
    }
    const reference = background < 0 ? light : luma(data, background);
    let chroma = 1;
    if (exterior && background >= 0) {
      const r = data[background], g = data[background+1], b = data[background+2];
      // Limit saturation to the available range instead of clipping a
      // single channel and brightening a shadow.
      const low = reference - Math.min(r, g, b), high = Math.max(r, g, b) - reference;
      if (low > light) chroma = light / low;
      if (high > 255 - light) chroma = Math.min(chroma, (255 - light) / high);
    }
    const coverage = exterior ? 0 : ((sample & 3) + 1) / 4;
    for (let c = 0; c < 3; c++) {
      const clean = background < 0 ? light : data[background+c];
      data[p+c] = exterior ? light + (clean - reference) * chroma : clean + (table[dye][c] - clean) * coverage;
    }
    // A half-brown, half-navy pixel can itself look violet. Neutralize
    // that tint at constant brightness unless the earned dye is purple.
    if (!exterior && !purple(table[dye], 0) && purple(data, p)) {
      const tint = Math.min(data[p], data[p+2]) - data[p+1];
      data[p] -= tint * .59;
      data[p+1] += tint * .41;
      data[p+2] -= tint * .59;
    }
  }
}

export function filmBeltPainter(bytes, frames, fighterRank, opponentRank, geometric = true) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const table = [...palette(fighterRank), ...palette(opponentRank)];
  const offset = frame => view.getUint32(frame * 4, true);
  if (offset(0) !== (frames + 1) * 4 || offset(frames) !== bytes.length) throw Error('Belt frames do not match the film');
  // Read the belts and a small margin for their edges. Unused tape slots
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
    if (geometric) {
      left = Math.max(0, left - pad);
      top = Math.max(0, top - pad);
      right = Math.min(ctx.canvas.width, right + pad);
      bottom = Math.min(ctx.canvas.height, bottom + pad);
    }
    const region = ctx.getImageData(left, top, right - left, bottom - top);
    const { data, width } = region;
    // Positive values store a cloth sample plus one. Reserve -1 for
    // contaminated exterior pixels, so they cannot become color donors.
    const mask = geometric && new Int16Array(data.length / 4);
    for (let i = start; i < end;) {
      const x = view.getUint16(i, true), y = view.getUint16(i + 2, true), count = view.getUint16(i + 4, true);
      let p = 4 * ((y - top) * width + x - left);
      if (mask) {
        const from = Math.max(0, x - left - fringe), to = Math.min(width, x - left + count + fringe);
        for (let row = Math.max(0, y - top - fringe); row <= Math.min(bottom - top - 1, y - top + fringe); row++) {
          for (let k = row * width + from; k < row * width + to; k++) {
            if (!mask[k] && purple(data, k * 4)) mask[k] = -1;
          }
        }
      }
      i += 6;
      for (let j = 0; j < count; j++, p += 4) {
        const sample = bytes[i++];
        if (mask) {
          mask[p / 4] = sample + 1;
          if ((sample & 3) !== 3) continue;
        }
        const rgb = table[sample >> 2];
        const coverage = ((sample & 3) + 1) / 4;
        for (let c = 0; c < 3; c++) data[p+c] += (rgb[c] - data[p+c]) * coverage;
      }
    }
    if (mask) restoreEdges(region, mask, table);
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
  // The older Double Leg registration encodes shadow opacity directly,
  // not subpixel geometry. Its two filmed belts are already neutral.
  return filmBeltPainter(bytes, clip.frames, fighterRank, opponentRank, registeredName !== 'double-leg');
}
