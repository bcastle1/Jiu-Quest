// A portrait and an orbit frame have different silhouettes. Measure where
// the light falls in hair-relative coordinates. Only these broad weights
// and the tone curve transfer. Strand detail stays in the Unreal capture.
const clamp = x => Math.max(0, Math.min(1, x));
const luma = (data, i) => Math.round(.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]);
const stops = [0, .03, .10, .20, .32, .42, .50, .58, .67, .75, .83, .90, .94, .97, .98, .99, .995, .999, 1];
const median = stops.indexOf(.50), highlight = stops.indexOf(.97), shadow = stops.indexOf(.03);
const columns = 5, rows = 4;
const peak = stops.indexOf(.995);
const shoulder = .4;
const visibleAlpha = 100, solidAlpha = 160;
const bound = (x, low, high) => Math.max(low, Math.min(high, x));
const levels = 1024;
// These captures have narrow temples or separated locks. Their portrait
// light can fall beyond the visible strands when the camera tilts.
const narrowStyles = new Set(['braided-updo', 'brush-cut', 'short-casual', 'swept-up']);
const compression = .68;
const diffuseStops = [.75, .90, .94, .97].map(p => stops.indexOf(p));

// The narrow silhouettes need a smaller step and more passes. Penalize
// extreme gradients so an occluded highlight stays on the nearest lock.
const narrowFit = {
  passes: 26, jointPasses: 10, measureFrom: 0, limit: 320, minSheen: .12, maxSlope: 5,
  damping: .52, stepX: 8, stepY: 3, penaltyX: .000008, penaltyY: .0008, penaltyLight: .019,
};
const braidFit = { ...narrowFit, passes: 34, minSheen: .075 };
const standardFit = {
  passes: 18, jointPasses: 7, measureFrom: 5, limit: 150, minSheen: .135, maxSlope: 2.5,
  damping: .92, stepX: 9, stepY: 1.4, penaltyX: .000018, penaltyY: .0004, penaltyLight: .007,
};

function quantiles(histogram, count) {
  let sum = histogram[0], value = 0;
  return stops.map(p => {
    while (sum <= p * (count - 1) && value < histogram.length - 1) sum += histogram[++value];
    return value;
  });
}

export function measurePortraitShine(data, width, dyed = false) {
  let left = width, top = data.length, right = 0, bottom = 0, count = 0;
  // Keep the existing opaque crop for color sampling. The visible crop
  // includes fine, translucent strands which can carry the rim light.
  let first = width, last = 0, upper = data.length, lower = 0, visible = 0;
  const histogram = new Uint32Array(256);
  // For dyed hair the three channels follow one palette. Sample its actual
  // highlights once from the fitted portrait, including clipped glints.
  const rgb = dyed && Array.from({ length: 3 }, () => new Uint32Array(256));
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < visibleAlpha) continue;
    const x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
    first = Math.min(first, x);
    last = Math.max(last, x);
    upper = Math.min(upper, y);
    lower = Math.max(lower, y);
    visible++;
    if (data[i + 3] <= solidAlpha) continue;
    histogram[luma(data, i)]++;
    if (rgb) for (let c = 0; c < 3; c++) rgb[c][data[i + c]]++;
    count++;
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
  const scaleX = 1 / (last - first + 1), scaleY = 1 / (lower - upper + 1);
  const cut = mid + shoulder * span;
  let flux = 0, momentX = 0, momentY = 0;
  let shadeSum = 0, shadeHeight = 0, opacity = 0;
  let sum = 0, cx = 0, cy = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < visibleAlpha) continue;
    const value = luma(data, i);
    // Cap the softer light at the glint threshold so a few hot tips
    // cannot determine the exposure for the entire side of the head.
    const soft = clamp((value - mid) / (cut - mid)) ** 2 * data[i + 3];
    shadeSum += soft;
    shadeHeight += soft * (Math.floor((i >> 2) / width) - upper) * scaleY;
    opacity += data[i + 3];
    const glint = Math.max(0, value - cut) * data[i + 3];
    momentX += glint * ((i >> 2) % width - first) * scaleX;
    momentY += glint * (Math.floor((i >> 2) / width) - upper) * scaleY;
    flux += glint;
    if (data[i + 3] <= solidAlpha) continue;
    const v = clamp((value - mid) / span);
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
  if (!sum || !flux) return null;
  return {
    first, upper, scaleX, scaleY, visible, cut,
    shadeY: shadeHeight / shadeSum, shadeStrength: shadeSum / opacity,
    focusX: momentX / flux, focusY: momentY / flux, strength: flux / (255 * count * span),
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

// The grid gives the broad lighting pattern. After applying its tone
// curve, a braid or a thin fade can shift the reflection. Fit a smooth
// exposure gradient to the visible strands in this specific camera.
// Positive gain draws from the available headroom. Negative gain leaves
// contrast in the dark strands, even at the far edge of the silhouette.
function response(z, gain, dark, bright) {
  const base = Math.max(0, z + dark);
  return gain < 0 ? .63 * base : .87 * Math.max(0, bright - z) * clamp(base * .77);
}

function fitReflection(samples, target, count, dark, bright, hist, fit) {
  let horizontal = 0, vertical = 0, exposure = 0;
  const narrow = fit !== standardFit;
  const { jointPasses, limit } = fit;
  let low = -limit, high = limit;
  let desired = target.strength * count;
  let knee = 1 - shoulder, slope = 1;
  for (let pass = 0; pass < fit.passes; pass++) {
    const measureCurve = pass >= fit.measureFrom;
    hist.fill(0);
    let light = 0, offsetX = 0, offsetY = 0;
    let xx = 0, xy = 0, yy = 0, dx = 0, dy = 0, total = 0;
    for (let j = 0; j < samples.length; j += 4) {
      const x = samples[j], y = samples[j + 1], z = samples[j + 2], alpha = samples[j + 3];
      const gain = horizontal * x + vertical * y + exposure;
      let value, derivative;
      if (narrow) {
        // Apply the whole gradient before rolling off the brightest strands.
        // This lets light reach the lower part of a lock even on a dark edge.
        const raw = z + gain;
        if (raw <= 0) continue;
        const roll = 1 / (1 + compression * raw);
        value = raw * roll;
        derivative = roll * roll;
      } else {
        const w = response(z, gain, dark, bright);
        const roll = 1 / (1 + Math.abs(gain));
        value = z + w * gain * roll;
        if (value <= 0) continue;
        derivative = w * roll * roll;
      }
      if (measureCurve && alpha * 255 > solidAlpha + .5) hist[Math.min(levels - 1, Math.round(value * 512))]++;
      const energy = (value > knee ? knee + slope * (value - knee) : value) * alpha;
      light += energy;
      offsetX += x * energy;
      offsetY += y * energy;
      const k = derivative * alpha * (value > knee ? slope : 1);
      total += k;
      dx += k * x;
      dy += k * y;
      xx += k * x * x;
      xy += k * x * y;
      yy += k * y * y;
    }
    if (!light || !total) break;
    if (!narrow && pass === 0) desired = bound(desired, .68 * light, 1.41 * light);
    // Account for the final color curve as the gradient converges. The
    // brightest half percent must remain distinct from the broader sheen.
    if (measureCurve) {
      let bin = levels - 1, n = 0;
      const top = fraction => {
        while (bin > 0 && n < fraction * count) n += hist[bin--];
        return (bin + 1) / 512;
      };
      const tip = Math.max(.33, top(.005));
      knee = Math.max(fit.minSheen, top(.03));
      slope = Math.min(fit.maxSlope, knee * (bright - .6) / (.6 * Math.max(.05, tip - knee)));
    }
    if (pass < jointPasses) {
      // Damped Newton step. Eliminate exposure first, then solve the two
      // position errors together. Give tilt more freedom than lateral drift.
      const penalty = fit.penaltyLight * desired;
      const px = fit.penaltyX * desired;
      const py = fit.penaltyY * desired;
      const difference = light - desired + penalty * exposure;
      total += penalty;
      const x = offsetX + (narrow ? px * horizontal : 0) - dx * difference / total;
      const y = offsetY + (narrow ? py * vertical : 0) - dy * difference / total;
      xx += px - dx * dx / total;
      yy += py - dy * dy / total;
      xy -= dx * dy / total;
      const det = xx * yy - xy * xy;
      if (!(det > 0)) break;
      const du = (xy * y - yy * x) / det, dv = (xy * x - xx * y) / det;
      const dg = -(difference + dx * du + dy * dv) / total;
      const step = Math.min(fit.damping, fit.stepX / Math.abs(du), fit.stepY / Math.abs(dv), .8 / Math.abs(dg));
      horizontal += du * step;
      vertical += dv * step;
      exposure += dg * step;
      if (narrow) {
        if (Math.max(Math.abs(du), Math.abs(dv), Math.abs(dg)) < .0003) break;
      } else {
        vertical = bound(vertical, -4.5, 4.5);
        exposure = bound(exposure, -.35, 3.2);
      }
    } else {
      // Ease off the lateral pull when only a few bright strands remain.
      if (narrow) {
        const slack = fit === braidFit ? .002 : .009;
        offsetX += light * Math.max(0, .32 - knee) * slack * Math.sign(horizontal);
        if (xx < 1e-9) break;
        // A hanging braid can cross a large gap in the silhouette. Keep
        // both axes free for a few steps after fixing exposure. Otherwise
        // centering the light horizontally can lift it back to the scalp.
        if (fit === braidFit && pass < jointPasses + 8) {
          const det = yy - xy * xy / xx + light * .0002;
          const dv = bound((xy * offsetX / xx - offsetY) / det, -4.5, 4.5);
          const du = bound(-(offsetX + xy * dv) / xx, -24, 24);
          vertical += dv * .5;
          horizontal += du * .5;
          continue;
        }
        if (Math.abs(offsetX) < .00005 * light) break;
      } else if (Math.abs(offsetX) < .00007 * light || light < desired * .36 || Math.abs(horizontal) >= 140 || !xx) break;
      if (offsetX > 0) high = horizontal;
      else low = horizontal;
      const next = horizontal - (narrow ? bound(.81 * offsetX / xx, -14, 14) : offsetX / xx);
      horizontal = next > low && next < high ? next : (low + high) / 2;
    }
  }
  return { horizontal, vertical, exposure };
}

function refineReflection(data, width, frame, target, scores, tone, hist, fit) {
  const narrow = fit !== standardFit;
  const { first, upper, scaleX, scaleY } = frame;
  const { mid, span, cut, focusX, focusY } = target;
  const dark = Math.max(.94, (cut - frame.tones[shadow]) / span);
  const bright = Math.max(.65, (target.tones[peak] - cut) / span);
  const samples = new Float32Array(frame.visible * 4);
  for (let i = 0, j = 0; i < data.length; i += 4) {
    if (data[i + 3] < visibleAlpha) continue;
    samples[j++] = ((i >> 2) % width - first) * scaleX - focusX;
    samples[j++] = (Math.floor((i >> 2) / width) - upper) * scaleY - focusY;
    samples[j++] = (tone[scores[i >> 2]] - cut) / span;
    samples[j++] = data[i + 3] / 255;
  }
  const { horizontal, vertical, exposure } = fitReflection(samples, target, frame.count, dark, bright, hist, fit);
  hist.fill(0);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const old = tone[scores[i >> 2]];
    const x = ((i >> 2) % width - first) * scaleX - focusX;
    const y = (Math.floor((i >> 2) / width) - upper) * scaleY - focusY;
    const gain = horizontal * x + vertical * y + exposure;
    const z = (old - cut) / span;
    let value;
    if (narrow) {
      const raw = z + gain;
      const divisor = raw > 0 ? 1 + raw * compression : 1 - Math.min(0, gain) * 1.5;
      value = cut + span * (raw / divisor);
    } else {
      value = old + response(z, gain, dark, bright) * gain / (1 + Math.abs(gain)) * span;
    }
    if (value < cut) {
      // Carry the actual strand texture into areas that lost the glint.
      const detail = .67 * (luma(data, i) - mid) + .16 * (old - mid) + .14 * (value - mid);
      const blend = clamp((cut - value) / span * 4.5) * clamp(Math.abs(gain) * 1.7);
      const t = detail / span;
      const diffuse = mid + (t < .12 ? detail : span * (.12 + .28 * (t - .12) / (t + .16)));
      value += (diffuse - value) * blend;
    }
    const rank = bound(Math.round(value * 4), 0, levels - 1);
    scores[i >> 2] = rank;
    if (data[i + 3] > solidAlpha) hist[rank]++;
  }
  // Anchor the diffuse tones, highlight and tip to the original palette.
  // Keep the upper knots separated when only a few strands are visible.
  const q = quantiles(hist, frame.count);
  const sheen = Math.max(4 * (cut + span * fit.minSheen), q[highlight]);
  const tip = Math.max(4 * (cut + span * .33), sheen + 2, q[peak]);
  const end = Math.max(4 * (cut + span * .38), tip + 1, q.at(-1));
  // Keep the softer sheen below the glint threshold in the portrait's
  // palette, especially on the shaded side of a very short cut.
  const fill = narrow ? diffuseStops.filter(i => q[i] > q[median] && q[i] < 4 * cut) : [];
  const from = q.slice(0, median + 1).concat(fill.map(i => q[i]), 4 * cut, sheen, tip, end);
  const convert = tones => {
    const start = tones[median] + shoulder * (tones[highlight] - tones[median]);
    const soft = fill.map(i => Math.min(tones[i], start - (highlight - i + 1) * (start - tones[median]) * .04));
    return curve(from, tones.slice(0, median + 1).concat(soft, start, tones[highlight], tones[peak], tones.at(-1)));
  };
  return { light: convert(target.tones), palette: target.palette && target.palette.map(convert), samples };
}

// The palette, clipped RGB channels and 8-bit rounding shift narrow glints
// after the broad lighting fit. Measure that residual in the final colors.
// Only move light within the strands that already carry the reflection.
function balanceGlints(data, width, frame, target, hist, glints) {
  const { first, upper, scaleX, scaleY } = frame;
  const { cut, focusX, focusY, tones, span } = target;
  const knee = Math.max(quantiles(hist, frame.count)[highlight], Math.ceil(cut));
  const tip = tones[peak];
  const points = new Float64Array(glints * 7);
  let size = 0, mass = 0, momentX = 0, momentY = 0;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < visibleAlpha) continue;
    const v = luma(data, i);
    if (v <= cut) continue;
    const x = ((i >> 2) % width - first) * scaleX - focusX;
    const y = (Math.floor((i >> 2) / width) - upper) * scaleY - focusY;
    const flux = alpha * (v - cut);
    mass += flux;
    momentX += x * flux;
    momentY += y * flux;

    // Keep the soft reflection within one tone step. Give the brightest
    // tips three levels of headroom while preserving channel differences.
    const floor = v >= tip ? tip - 3 : v >= knee ? knee - 1 : cut;
    const ceiling = v < knee ? knee + 1 : tip + 3;
    const down = Math.floor(Math.min(v - cut, v - floor, data[i], data[i + 1], data[i + 2]));
    const up = Math.min(ceiling - v, 255 - Math.max(data[i], data[i + 1], data[i + 2]));
    if (down < 1 || up < 1) continue;
    points[size++] = x;
    points[size++] = y;
    points[size++] = alpha;
    points[size++] = i;
    points[size++] = down * .995;
    points[size++] = up;
    points[size++] = Math.min(up, down + .3 * span);
  }
  if (!size) return;

  // Fit a smooth adjustment with limits for each pixel. Exposure resists
  // darkening the entire lock to reach a position outside its silhouette.
  let side = 0, tilt = 0, exposure = 0;
  const exposurePenalty = .007 * mass, tiltPenalty = .000001 * mass;
  for (let pass = 0; pass < 34; pass++) {
    let dx = momentX, dy = momentY + tiltPenalty * tilt, energy = exposurePenalty * exposure;
    let xx = 0, xy = 0, yy = tiltPenalty, cx = 0, cy = 0, total = exposurePenalty;
    for (let j = 0; j < size; j += 7) {
      const x = points[j], y = points[j + 1], alpha = points[j + 2], scale = points[j + 6];
      const gain = (x * side + y * tilt + exposure) * scale;
      const roll = 1 / (1 + Math.abs(gain) / points[j + (gain < 0 ? 4 : 5)]);
      const w = alpha * scale * roll * roll;
      const change = gain * roll * alpha;
      dx += x * change;
      dy += y * change;
      energy += change;
      xx += w * x * x;
      xy += w * x * y;
      yy += w * y * y;
      cx += w * x;
      cy += w * y;
      total += w;
    }
    // Eliminate exposure, then settle the lateral error with tilt fixed
    // if the requested height cannot be reached on the visible strands.
    dx -= cx * energy / total;
    dy -= cy * energy / total;
    xx -= cx * cx / total;
    xy -= cx * cy / total;
    yy -= cy * cy / total;
    if (xx < 1e-10) break;
    const dv = pass < 19 ? bound(tilt + (xy * dx / xx - dy) / (yy - xy * xy / xx), -80, 80) - tilt : 0;
    const du = bound(-(dx + xy * dv) / xx, -250, 250);
    const dg = -(energy + cx * du + cy * dv) / total;
    const step = Math.min(.93, 1 / Math.abs(dg), 6 / Math.abs(dv));
    side += du * step;
    tilt += dv * step;
    exposure += dg * step;
    if (Math.max(Math.abs(du), Math.abs(dv), Math.abs(dg)) < .00001) break;
  }

  // Carry the horizontal moment lost to rounding into the next glint.
  // Limit each channel to one of its two nearest valid integer values.
  let carry = 0;
  for (let j = 0; j < size; j += 7) {
    const x = points[j], y = points[j + 1], i = points[j + 3];
    const gain = (x * side + y * tilt + exposure) * points[j + 6];
    const delta = gain / (1 + Math.abs(gain) / points[j + (gain < 0 ? 4 : 5)]);
    const weight = points[j + 2] * x;
    const shift = weight ? bound(Math.round(delta + carry / weight), Math.floor(delta), Math.ceil(delta)) : Math.round(delta);
    carry += weight * (delta - shift);
    for (let c = 0; c < 3; c++) data[i + c] += shift;
  }
}

// A steep view can hide the temple that carries the strongest reflection
// in the portrait. Match the height of the broader light independently,
// keeping both the shadows and the already balanced bright tips fixed.
function matchFill(data, width, frame, target, points) {
  const { mid, cut, shadeY, shadeStrength } = target;
  const range = cut - mid;
  let size = 0, fixed = 0, moment = 0, visible = 0, original = 0;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < visibleAlpha) continue;
    visible += alpha;
    const value = luma(data, i);
    if (value <= mid) continue;
    const y = (Math.floor((i >> 2) / width) - frame.upper) * frame.scaleY - shadeY;
    if (value >= cut) {
      fixed += alpha;
      moment += y * alpha;
      continue;
    }
    const u = (value - mid) / range;
    original += u * u * alpha;
    points[size++] = i;
    points[size++] = y;
    points[size++] = u;
    points[size++] = alpha;
  }
  if (!size) return;

  // Fit exposure and slope together. The bounded curve is monotone within
  // each row, so a bright lock retains the original strand pattern.
  const energy = fixed + original;
  const desired = energy + .8 * (shadeStrength * visible - energy);
  const biasPenalty = .007 * energy, slopePenalty = .00045 * energy;
  let slope = 0, bias = 0;
  for (let pass = 0; pass < 6; pass++) {
    let difference = fixed - desired + biasPenalty * bias;
    let offset = moment + slopePenalty * slope;
    let weight = biasPenalty, dy = 0, yy = slopePenalty;
    for (let j = 0; j < size; j += 4) {
      const y = points[j + 1], u = points[j + 2], alpha = points[j + 3];
      const gain = bias + slope * y;
      const roll = 1 / (1 + Math.abs(gain) * (gain > 0 ? u : 1 - u));
      const value = u + u * (1 - u) * gain * roll;
      const light = alpha * value * value;
      const w = 2 * alpha * value * u * (1 - u) * roll * roll;
      difference += light;
      offset += light * y;
      weight += w;
      dy += w * y;
      yy += w * y * y;
    }
    const ds = bound(slope + (dy * difference / weight - offset) / (yy - dy * dy / weight), -14, 14) - slope;
    const db = bound(bias - (difference + dy * ds) / weight, -2, 2) - bias;
    slope += .85 * ds;
    bias += .85 * db;
    if (Math.max(Math.abs(ds), Math.abs(db)) < .001) break;
  }
  for (let j = 0; j < size; j += 4) {
    const i = points[j], u = points[j + 2], value = luma(data, i);
    const gain = bias + slope * points[j + 1];
    const delta = range * u * (1 - u) * gain / (1 + Math.abs(gain) * (gain > 0 ? u : 1 - u));
    const low = Math.max(mid + 1 - value, -data[i], -data[i + 1], -data[i + 2]);
    const high = Math.min(Math.floor(cut) - value, 255 - Math.max(data[i], data[i + 1], data[i + 2]));
    const shift = bound(Math.round(delta), low, high);
    for (let c = 0; c < 3; c++) data[i + c] += shift;
  }
}

export function matchPortraitShine(data, width, target, scores, style) {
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
      if (data[i + 3] > solidAlpha) hist[score]++;
    }
  }
  const ranks = quantiles(hist, frame.count);
  const tone = curve(ranks, target.tones);
  const fit = style === 'twisted-braids' ? braidFit : narrowStyles.has(style) ? narrowFit : standardFit;
  const { light, palette, samples } = refineReflection(data, width, frame, target, scores, tone, hist, fit);
  let glints = 0;
  if (fit !== standardFit) hist.fill(0);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const v = luma(data, i), rank = scores[i >> 2];
    if (palette) {
      for (let c = 0; c < 3; c++) data[i + c] = palette[c][rank];
    } else {
      // Natural hair retains the hue of each captured strand.
      const change = light[rank] - v;
      const scale = Math.min(.4, .38 * change / Math.max(v, 1));
      for (let c = 0; c < 3; c++) data[i + c] += change + (data[i + c] - v) * scale;
    }
    if (fit !== standardFit && data[i + 3] >= visibleAlpha) {
      const value = luma(data, i);
      if (data[i + 3] > solidAlpha) hist[value]++;
      if (value > target.cut) glints++;
    }
  }
  if (glints) {
    balanceGlints(data, width, frame, target, hist, glints);
    // The reflection fit no longer needs its per-strand scratch space.
    matchFill(data, width, frame, target, samples);
  }
}
