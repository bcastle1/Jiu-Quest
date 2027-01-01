// A portrait and an orbit frame have different silhouettes. Measure where
// the light falls in hair-relative coordinates. Only these broad weights
// and the tone curve transfer. Strand detail stays in the Unreal capture.
const clamp = x => Math.max(0, Math.min(1, x));
const luma = (data, i) => Math.round(.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]);
const stops = [0, .03, .10, .20, .32, .42, .50, .58, .67, .75, .83, .90, .94, .97, .98, .99, .995, .999, 1];
const median = stops.indexOf(.50), highlight = stops.indexOf(.97), shadow = stops.indexOf(.03);
const columns = 5, rows = 4;
const levels = 1024;

function quantiles(histogram, count) {
  let sum = histogram[0], value = 0;
  return stops.map(p => {
    while (sum <= p * (count - 1) && value < histogram.length - 1) sum += histogram[++value];
    return value;
  });
}

export function measurePortraitShine(data, width, dyed = false) {
  let left = width, top = data.length, right = 0, bottom = 0, count = 0;
  const histogram = new Uint32Array(256);
  // For dyed hair the three channels follow one palette. Sample its actual
  // highlights once from the fitted portrait, including clipped glints.
  const rgb = dyed && Array.from({ length: 3 }, () => new Uint32Array(256));
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] <= 160) continue;
    histogram[luma(data, i)]++;
    if (rgb) for (let c = 0; c < 3; c++) rgb[c][data[i + c]]++;
    count++;
    const x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (count < 50) return null;
  const tones = quantiles(histogram, count);
  const mid = tones[median], span = tones[highlight] - mid;
  if (span < 4) return null;
  const sx = 1 / (right - left + 1), sy = 1 / (bottom - top + 1);
  const light = new Float32Array(columns * rows);
  let sum = 0, cx = 0, cy = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] <= 160) continue;
    const v = clamp((luma(data, i) - mid) / span);
    if (v <= .2) continue;
    const x = ((i >> 2) % width - left) * sx, y = (Math.floor((i >> 2) / width) - top) * sy;
    const energy = (v - .2) ** 2;
    sum += energy;
    cx += x * energy;
    cy += y * energy;
    // Bilinear weights let a lock move through a cell boundary smoothly.
    const u = x * (columns - 1), vRow = y * (rows - 1);
    const j = Math.floor(u), k = Math.floor(vRow), slot = k * columns + j;
    const a = u - j, b = vRow - k;
    light[slot] += energy * (1 - a) * (1 - b);
    light[slot + 1] += energy * a * (1 - b);
    light[slot + columns] += energy * (1 - a) * b;
    light[slot + columns + 1] += energy * a * b;
  }
  if (!sum) return null;
  return {
    left, top, sx, sy, count, mid, span, tones, x: cx / sum, y: cy / sum,
    light: light.map(value => value / sum),
    palette: rgb && rgb.map(bins => quantiles(bins, count)),
  };
}

function curve(from, to) {
  const table = new Float32Array(levels);
  let k = 0;
  for (let i = 0; i < levels; i++) {
    while (k < from.length - 2 && i > from[k + 1]) k++;
    const t = clamp((i - from[k]) / Math.max(1, from[k + 1] - from[k]));
    table[i] = to[k] + t * (to[k + 1] - to[k]);
  }
  return table;
}

export function matchPortraitShine(data, width, target, scores) {
  if (!target) return;
  const frame = measurePortraitShine(data, width);
  if (!frame) return;
  // Favor the lit side and account for the width of the reflection. Keep
  // the vertical correction weaker because the camera can tilt above the head.
  const bias = frame.light.map((value, i) => {
    const x = i % columns / (columns - 1) - .45, y = Math.floor(i / columns) / (rows - 1) - .45;
    const local = Math.sqrt(target.light[i] + .012) - Math.sqrt(value + .012);
    return 4.9 * (target.x - frame.x) * x + 2.2 * (target.y - frame.y) * y + 2.1 * local;
  });
  const hist = new Uint32Array(levels);
  const { mid, span } = frame;
  const low = frame.tones[shadow];
  const lowerRange = Math.max(mid - low, span * .48);
  // Re-rank the visible strands. The score is never painted directly.
  for (let y = 0; y < data.length / (4 * width); y++) {
    const row = clamp((y - frame.top) * frame.sy) * (rows - 1);
    const k = Math.min(rows - 2, Math.floor(row)), b = row - k;
    for (let x = 0; x < width; x++) {
      const index = y * width + x, i = index * 4;
      if (!data[i + 3]) continue;
      const col = clamp((x - frame.left) * frame.sx) * (columns - 1);
      const j = Math.min(columns - 2, Math.floor(col)), a = col - j;
      const z = k * columns + j;
      const gain = (bias[z] * (1 - a) + bias[z + 1] * a) * (1 - b)
        + (bias[z + columns] * (1 - a) + bias[z + columns + 1] * a) * b;
      const v = luma(data, i);
      const t = (v - mid) / (v > mid ? span : lowerRange);
      const adjusted = t + clamp(.9 * t + 1) * Math.max(-.73, Math.min(1.7, gain));
      // Leave headroom beyond both ends of the usual shadow-to-glint range.
      const score = Math.min(levels - 1, Math.max(0, Math.round((adjusted + 1.4) * 210)));
      scores[index] = score;
      if (data[i + 3] > 160) hist[score]++;
    }
  }
  const ranks = quantiles(hist, frame.count);
  const light = curve(ranks, target.tones);
  const palette = target.palette && target.palette.map(channel => curve(ranks, channel));
  const fade = Math.max(mid - low, 2) * .84;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const v = luma(data, i), rank = scores[i >> 2];
    const weight = clamp((Math.max(v, light[rank]) - low) / fade);
    if (palette) {
      for (let c = 0; c < 3; c++) data[i + c] += (palette[c][rank] - data[i + c]) * weight;
    } else {
      // Natural hair retains the hue of each captured strand.
      const change = (light[rank] - v) * weight;
      const scale = Math.min(.4, .38 * change / Math.max(v, 1));
      for (let c = 0; c < 3; c++) data[i + c] += change + (data[i + c] - v) * scale;
    }
  }
}
