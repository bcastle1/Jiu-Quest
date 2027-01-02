// Each orbit camera uses the actual studio light on the cloth, belt and
// exposed skin. The two small top corners encode the patch UVs and rank bar.
// Separate 4x3 sheets keep face and groom downloads local to the current arc.
import { emblemAssets, patchEdge } from './athlete.js';
import { athleteHeadPicture } from './athleteHeads.js';
import { fitJacket, grid } from './profileJacket.js';
import { hasFeminineBody } from './athleteBody.js';
import crowns from './profileCrowns.json' with { type: 'json' };
import { matchPortraitShine, measurePortraitShine } from './profileHighlights.js';
import { shadeProfileHair } from './profileHair.js';
import groomTones from './profileGroomTones.json' with { type: 'json' };
import { portraitSkin, portraitFeatures } from './portraitSkin.js';
import { photographedSkinWeight } from './athleteSkin.js';
import { profileAsset } from './profileMedia.js';
import { sheetFor } from './profileTake.js';
import tiles from './profileTiles.json' with { type: 'json' };
import collars from './profileCollars.json' with { type: 'json' };
import crops from './profileCrops.json' with { type: 'json' };

const root = '/assets/profile-orbit/';
const clamp = t => Math.min(1, Math.max(0, t));
const rgb = hex => [0, 2, 4].map(i => parseInt(hex.slice(i + 1, i + 3), 16));

function buffer(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Profile layers unavailable');
  return ctx;
}

async function image(url, signal) {
  const file = new Image();
  if (url.startsWith('https://')) {
    file.crossOrigin = 'anonymous';
    file.referrerPolicy = 'no-referrer';
  }
  file.src = url;
  await file.decode();
  signal.throwIfAborted();
  return file;
}

// The wrist swatch and grade come from the same front artwork as ProfileArms.
function wrist(source) {
  const ctx = buffer(19, 19);
  ctx.drawImage(source, 694, 853, 19, 19, 0, 0, 19, 19);
  const pixels = ctx.getImageData(0, 0, 19, 19).data;
  const skin = [0, 0, 0];
  for (let i = 0; i < pixels.length; i += 4) {
    for (let c = 0; c < 3; c++) skin[c] += pixels[i + c] / (19 * 19);
  }
  return skin;
}

function badgePixels(art, jacket) {
  if (!art) return null;
  const ctx = buffer(128, 151);
  ctx.shadowColor = patchEdge(jacket);
  ctx.shadowBlur = 6;
  ctx.imageSmoothingQuality = 'high';
  // Prefilter the insignia before sampling it on the sloped lapel.
  ctx.filter = 'blur(1.5px)';
  const scale = Math.min(128 / art.width, 151 / art.height);
  const w = art.width * scale, h = art.height * scale;
  ctx.drawImage(art, (128 - w) / 2, (151 - h) / 2, w, h);
  return ctx.getImageData(0, 0, 128, 151).data;
}

function dress(ctx, plate, shot, colors, fit) {
  const { width, height } = plate;
  if (ctx.canvas.width !== width) ctx.canvas.width = width;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(plate, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height);
  const data = pixels.data;
  const [px, py, bx, by] = tiles[shot.name];
  const patch = ctx.getImageData(0, 0, 128, 128).data;
  const tape = ctx.getImageData(width - 128, 0, 128, 128).data;
  const rank = bx >= 0 && ctx.getImageData(bx, by, 128, 128).data;
  const { jacket, pants, belt, skin, badge, stripes } = colors;
  const cloth = fit?.cloth;
  if (cloth) cloth.fill(0);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    // Only the jacket has red material coverage in the Unreal plate.
    if (cloth) cloth[i >> 2] = 255 * clamp((r - Math.max(g, b) - 2) / 15);
    const common = Math.min(r, g, b);
    const glow = common <= 39 && Math.max(r, g, b) - common > 60;
    const top = (r - common) / 255, legs = (g - common) / 255, band = (b - common) / 255;
    for (let c = 0; c < 3; c++) {
      data[i + c] = jacket[c] * top + pants[c] * legs + belt[c] * band +
        (glow ? common : skin[c] * common / 180);
    }
  }
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const k = (y * 128 + x) * 4;
      if (badge && px >= 0 && patch[k + 2] > 128) {
        const i = ((py + y) * width + px + x) * 4;
        const j = (Math.round(patch[k + 1] * 150 / 255) * 128 + Math.round(patch[k] * 127 / 255)) * 4;
        const alpha = badge[j + 3] / 255;
        if (cloth) cloth[i >> 2] *= 1 - alpha;
        for (let c = 0; c < 3; c++) data[i + c] += (badge[j + c] * .91 - data[i + c]) * alpha;
      }
      if (bx >= 0 && tape[k + 2] > 128) {
        const t = tape[k] / 15 - 1;
        if (t < 0) continue;
        const i = ((by + y) * width + bx + x) * 4;
        const stripe = (t - 1.3) / 2.1;
        const pigment = stripe >= 0 && stripe < stripes && stripe % 1 < 1.18 / 2.1 ? [247, 243, 233] : [17, 20, 26];
        const light = (rank[k + 2] - Math.min(rank[k], rank[k + 1], rank[k + 2])) / 255;
        for (let c = 0; c < 3; c++) data[i + c] += light * (pigment[c] - belt[c]);
      }
    }
  }
  if (fit) fitJacket(ctx, pixels, fit, shot);
  else ctx.putImageData(pixels, 0, 0);
  ctx.clearRect(0, 0, 128, 128);
  ctx.clearRect(width - 128, 0, 128, 128);
}

function paintCell(ctx, sheet, cell, bun) {
  const w = sheet.naturalWidth / 4, h = sheet.naturalHeight / 3;
  // A baked topknot can reach above the camera used for the jacket.
  // Reframe only the rows above the scalp, leaving the face registered.
  if (bun) {
    const { crown, pitch, strip } = bun;
    const safe = Math.ceil(headProjection(pitch)(5 / 1440).row / 1.6);
    const top = Math.round(crown[0]);
    const x = cell.column * w, y = cell.row * h;
    strip.clearRect(0, 0, w, top);
    strip.drawImage(sheet, x, y, w, top, 0, 0, w, top);
    const ink = strip.getImageData(0, 0, w, top).data;
    let first = 3;
    while (first < ink.length && ink[first] < 24) first += 4;
    const start = Math.floor(first / (w * 4));
    if (start < safe && safe < top) {
      ctx.drawImage(sheet, x, y + start, w, top - start, 0, safe, w, top - safe);
      ctx.drawImage(sheet, x, y + top, w, h - top, 0, top, w, h - top);
      return;
    }
  }
  ctx.drawImage(sheet, cell.column * w, cell.row * h, w, h, 0, 0, ctx.canvas.width, ctx.canvas.height);
}

// These samples are the two scalp edges at five heights in the bare
// Unreal capture. Fade to a steady width above the crown and below the
// temples so a braid keeps its shape as it passes the ear.
const levels = [.10, .30, .52, .74, .96];
function spanAt(crown, t) {
  let i = 0;
  while (i < levels.length - 2 && t > levels[i + 1]) i++;
  const mix = clamp((t - levels[i]) / (levels[i + 1] - levels[i]));
  const x = 2 + i * 2;
  const left = crown[x] + (crown[x + 2] - crown[x]) * mix;
  const right = crown[x + 1] + (crown[x + 3] - crown[x + 1]) * mix;
  return [left, right - left];
}

function fitHair(ctx, source, from, to, firstRow, pitch) {
  // Crown measurements and the collar/face landmarks are on a 260 × 280
  // grid. Keep fractional positions when sampling the full camera pixels.
  const unit = source.width / 260;
  const [top, depth] = to;
  const stretch = Math.min(1.16, Math.max(.86, from[1] / depth));
  const safe = headProjection(pitch)(4 / 1440).row / unit;
  const hairTop = top + (firstRow / unit - from[0]) / stretch;
  // Tall buns can extend out of the garment camera. Fit only the part
  // above the crown, keeping the hairline and the temples in place.
  const upper = hairTop < safe && top > safe ? (from[0] - firstRow / unit) / (top - safe) : stretch;
  if (from === to && upper === 1) {
    ctx.drawImage(source, 0, 0);
    return;
  }
  const width = c => c[9] - c[8] + c[11] - c[10];
  const axis = c => (c[8] + c[9] + c[10] + c[11]) / 4;
  const normal = Math.min(1.14, Math.max(.86, width(to) / width(from)));
  const center = axis(to), pivot = axis(from);
  const row = y => {
    const d = y / unit - top;
    return (from[0] + d + ((d < 0 ? upper : stretch) - 1) * Math.min(depth, d)) * unit;
  };
  for (let y = 0; y < source.height; y += 2) {
    const t = ((y + 1) / unit - top) / depth;
    const weight = clamp((t + .15) / .37) * clamp((1.45 - t) / .49);
    let scale = normal, x = center - pivot * normal;
    if (weight) {
      const [left, span] = spanAt(from, t);
      const [target, size] = spanAt(to, t);
      const ratio = Math.min(1.18, Math.max(.82, size / span));
      scale += (ratio - normal) * weight;
      x += (target + size / 2 - (left + span / 2) * ratio - x) * weight;
    }
    const sy = row(y);
    ctx.drawImage(source, 0, sy, source.width, row(y + 2) - sy, x * unit, y, source.width * scale, 2);
  }
}

// The three portrait lights follow the camera in the isolated groom passes.
// Color the hair before fitting it. Skin, beards and baked heads keep their
// own studio lighting.
function paintHair(ctx, brush, set, look, shot) {
  const { source, knots } = groomTones[look.hair];
  const { width, height } = brush.canvas;
  brush.clearRect(0, 0, width, height);
  paintCell(brush, set.hair, set.cell);
  const image = brush.getImageData(0, 0, width, height);
  const data = image.data;
  let first = 3;
  while (first < data.length && data[first] < 24) first += 4;
  shadeProfileHair(data, knots, look.color);
  matchPortraitShine(data, width, look.shine, look.scores, look.hair);
  brush.putImageData(image, 0, 0);
  fitHair(ctx, brush.canvas, crowns[source][shot.name], crowns[look.id][shot.name],
    Math.floor(first / (width * 4)), shot.pitch);
}

// Project the eyes and lips into the close-up camera. The exposure used
// to lift skin must not brighten the whites of the eyes or erase brow hair.
function tintHead(ctx, transform, id, shot, withHair = false) {
  const { eyes, mouth } = portraitFeatures(id);
  const { width, height } = ctx.canvas;
  const unit = width / 260;
  const image = ctx.getImageData(0, 0, width, height);
  const data = image.data;
  const yaw = shot.angle * Math.PI / 180;
  const pitch = shot.pitch * Math.PI / 180;
  const radius = shot.pitch ? 340 : 325;
  const tilt = Math.atan2(radius * Math.sin(pitch) - 74.5, radius * Math.cos(pitch));
  const distance = Math.hypot(radius * Math.sin(pitch) - 74.5, radius * Math.cos(pitch));
  const c = Math.cos(yaw), s = Math.sin(yaw);
  function pin(x, row, z) {
    const height = 4.4 - (row - 135) * .108;
    const forward = x * s + z * c;
    const scale = 1866 / (distance - forward * Math.cos(tilt) - height * Math.sin(tilt));
    return [130 + scale * (x * c - z * s), 140 - scale * (height * Math.cos(tilt) - forward * Math.sin(tilt))];
  }
  const left = pin(-2.7, eyes, 12.1), right = pin(3.65, eyes, 12.1), lip = pin(.45, mouth, 13.6);
  const { channels, detail, lift } = transform;
  const front = clamp((c + .14) * 2.7);
  const eyeWidth = 6 + 9 * Math.max(0, c);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const luma = (54 * r + 183 * g + 19 * b + 128) >> 8;
    let weight = withHair ? photographedSkinWeight(r, g, b) : 1;
    if (!weight) continue;
    if (front > 0) {
      const x = (i / 4 % width) / unit, y = Math.floor(i / (4 * width)) / unit;
      const area = (point, w, h, offset = 0) => clamp(1.8 - 1.8 * (((x - point[0]) / w) ** 2 + ((y - point[1] + offset) / h) ** 2));
      const eye = Math.max(area(left, eyeWidth, 10), area(right, eyeWidth, 10));
      const lips = area(lip, 10 + 12 * c, 12);
      const strand = clamp((24 - r + b) / 20);
      weight *= 1 - front * Math.max(eye * Math.max(strand, .62), lips * clamp((b - g + 21) / 23) * (lift > 0 ? .7 : .35));
      if (lift > 0) {
        const brows = Math.max(area(left, eyeWidth + 4, 6, 10),
          area(right, eyeWidth + 4, 6, 10));
        weight *= 1 - front * brows * strand * .8;
      }
    }
    for (let k = 0; k < 3; k++) {
      const value = data[i + k];
      data[i + k] += weight * (channels[k][luma] + value * detail - value);
    }
  }
  ctx.putImageData(image, 0, 0);
}

function clipToCollar(ctx, edges, yaw) {
  const side = Math.sin(yaw);
  const edge = (row, right) => {
    const direction = right ? 1 : -1;
    const rear = clamp((side * direction - .08) * 3);
    // Ease into the back of the collar just below the ear. Give the chin
    // more room before it meets the front of the jacket.
    const early = 28 * clamp((9 - row) / 26) ** 2 - 2;
    const late = 24 * clamp((31 - row) / 20) ** 2;
    const inset = late + (early - late) * rear;
    const i = Math.max(row, 0) + Number(right);
    let x = edges[i];
    for (let k = -8; k <= 8; k += 2) {
      if (i + k < 0 || i + k >= edges.length) continue;
      const limit = edges[i + k] + direction * Math.abs(k) * .45;
      x += rear * direction * Math.min(0, direction * (limit - x));
    }
    return x + inset * direction;
  };
  ctx.beginPath();
  ctx.moveTo(0, 130);
  for (let j = -24; j < edges.length; j += 2) ctx.lineTo(edge(j, false), 158 + j);
  for (let j = edges.length - 2; j >= -24; j -= 2) ctx.lineTo(edge(j, true), 158 + j);
  ctx.lineTo(260, 130);
  ctx.lineTo(260, 0);
  ctx.lineTo(0, 0);
  ctx.closePath();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
}

function paintHead(ctx, brush, set, look, shot) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const bun = look.nativeTake && look.hair === 'updo-buns';
  paintCell(ctx, set.face, set.cell, bun && { crown: crowns[look.id][shot.name], pitch: shot.pitch, strip: brush });
  const yaw = shot.angle * Math.PI / 180;
  // Some donor necks extend through the back of the gi. The collar
  // profile follows the Unreal depth capture in the same camera.
  if (!look.nativeTake || !/bob|bangs|braids|buns/.test(look.hair)) {
    ctx.save();
    ctx.scale(ctx.canvas.width / 260, ctx.canvas.height / 280);
    clipToCollar(ctx, collars[shot.name], yaw);
    ctx.restore();
  }
  if (look.transform) tintHead(ctx, look.transform, look.id, shot, Boolean(look.nativeTake || look.baseTake));
  if (look.nativeTake) return;
  // The beard is already registered to this face's jaw and camera.
  // Hair goes over the beard, as in the front portrait.
  if (set.beard) paintCell(ctx, set.beard, set.cell);
  if (set.hair) paintHair(ctx, brush, set, look, shot);
}

// Different jaw widths can expose the background between the chin and
// lapels. Test only that small opening in the registered 1440px view. Leave
// air connected to the outside untouched, including between hair and shoulders.
function collarLining(coat, portrait, brush, shot) {
  const width = 224, top = 214, rows = 96, left = -124;
  const x = brush.canvas.width / 2 + left;
  brush.clearRect(0, 0, brush.canvas.width, rows);
  brush.save();
  brush.translate(0, -top);
  positionHead(brush, portrait, shot.pitch, 1440);
  brush.drawImage(coat.canvas, (brush.canvas.width - coat.canvas.width) / 2, 0);
  brush.restore();
  const data = brush.getImageData(x, 0, width, rows).data;
  const queue = new Uint16Array(width * rows);
  let count = 0;
  function visit(i) {
    if (data[i * 4 + 3] >= 128) return;
    data[i * 4 + 3] = 255;
    queue[count++] = i;
  }
  for (let i = 0; i < width; i++) {
    visit(i);
    visit(i + width * (rows - 1));
  }
  for (let y = 0; y < rows; y++) {
    visit(y * width);
    visit((y + 1) * width - 1);
  }
  for (let n = 0; n < count; n++) {
    const i = queue[n];
    if (i % width) visit(i - 1);
    if ((i + 1) % width) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i + width < queue.length) visit(i + width);
  }
  let path;
  for (let i = 0; i < queue.length; i++) {
    if (data[i * 4 + 3] >= 128) continue;
    // Overlap the adjacent opaque pixels by one so zooming does not
    // introduce a translucent seam along the dark shirt.
    path ??= new Path2D();
    path.rect(left + i % width - 1, top + Math.floor(i / width) - 1, 3, 3);
  }
  return path;
}

// The orbit lens points at 162.5 cm, the gi lens at 88 cm. Match the
// portrait's 1400 × 2738 crop in the 2400 × 3000 source at eye level,
// returning to the garment camera by the collar. Coordinates are measured
// in the original 416 × 448 head capture, before scaling for the display.
function headProjection(pitch) {
  const f = 2985.640646;
  const a = pitch * Math.PI / 180, radius = pitch ? 340 : 325;
  const delta = Math.atan2(radius * Math.sin(a) - 74.5, radius * Math.cos(a)) - a;
  const c = Math.cos(delta), s = Math.sin(delta);
  const crop = crops[pitch];
  return y => {
    const level = pitch ? 0 : clamp((265 - y * 1760) / 120);
    const height = crop.height + (2738 / 1.5 - crop.height) * level;
    const top = crop.top + (166 / 1.5 - crop.top) * level;
    const slope = (y * height + top - 1000) / f;
    const k = c + slope * s;
    const row = 224 - f * (s - slope * c) / k;
    const sx = (1 - level) / crop.height + level * (1350 / 1400) / 1760;
    const x = -(25 + level / 3) * sx;
    return { row, x, half: 208 * k * sx };
  };
}

// Project directly onto the final canvas. In particular, at high zoom the
// fine strands never pass through the smaller full-body plate.
function positionHead(ctx, head, pitch, height) {
  const project = headProjection(pitch);
  const center = ctx.canvas.width / 2;
  const unit = head.height / 448;
  let previous = project(0);
  for (let y = 0; y < ctx.canvas.height && previous.row < 448; y += 2) {
    const next = project((y + 2) / height);
    const half = (next.half + previous.half) * height / 2;
    ctx.drawImage(head, 0, previous.row * unit, head.width, (next.row - previous.row) * unit,
      center + next.x * height - half, y, half * 2, 2);
    previous = next;
  }
}

// Only fitted bodies need the projected panel geometry and cloth lighting.
async function jacketFit(fighter, signal) {
  const [source, light, arms] = await Promise.all([
    image(new URL('./profileJacketFit.webp', import.meta.url).href, signal),
    image(athleteHeadPicture(fighter).jacket, signal),
    image('/assets/unreal-athlete/profile/hips-fitted.webp', signal),
  ]);
  // Read only the two tiles in view. A full-size canvas would keep a second
  // copy of every camera's projection in memory on the phone.
  const ctx = buffer(grid, grid);
  function tile(x, y) {
    ctx.drawImage(source, x, y, grid, grid, 0, 0, grid, grid);
    return ctx.getImageData(0, 0, grid, grid).data;
  }
  return { tile, light, arms };
}

// Never project the edge of the front silhouette onto a visible side.
// Distance to the nearest opening, including between sleeve and torso,
// provides a soft transition to the original fabric around each seam.
function featherCloth(fabric) {
  const step = 900 * 4;
  for (let i = step + 3; i < fabric.length; i += 4) {
    fabric[i] = Math.min(fabric[i], 1 + Math.min(fabric[i - 4], fabric[i - step]));
  }
  for (let i = fabric.length - step - 1; i > 0; i -= 4) {
    fabric[i] = Math.min(fabric[i], 1 + Math.min(fabric[i + 4], fabric[i + step]));
  }
  for (let i = 3; i < fabric.length; i += 4) {
    const t = clamp((fabric[i] - 4) / 24);
    fabric[i] = 255 * t * t * (3 - 2 * t);
  }
}

// Rebuild only the cloth in portrait rows 280–1019. Match the additive
// jacket layer and the bent sleeve pass in ProfileArms, without hands,
// hair or embroidery. Camera-specific occlusion is applied in fitJacket.
function portraitCloth({ tile, light, arms }, photo, jacket) {
  const ctx = buffer(900, 740);
  function pixels(source, y) {
    ctx.clearRect(0, 0, 900, 740);
    ctx.drawImage(source, 0, y);
    return ctx.getImageData(0, 0, 900, 740).data;
  }
  const fabric = pixels(photo, -280), tint = pixels(light, -280), pose = pixels(arms, 0);
  for (let i = 0; i < fabric.length; i += 4) {
    const arm = pose[i+3] / 255;
    const coverage = (1 - arm) * tint[i+1] + arm * pose[i];
    const opaque = coverage > 39 && arm * pose[i+1] < 3;
    for (let c = 0; c < 3; c++) {
      const panel = fabric[i+c] + tint[i+c] * jacket[c] / 255;
      const sleeve = pose[i] * jacket[c] / 255 + pose[i+2];
      fabric[i+c] = (1 - arm) * panel + arm * sleeve;
    }
    fabric[i+3] = 255 * opaque;
  }
  featherCloth(fabric);
  return { tile, fabric, cloth: new Uint8ClampedArray(1024 * 1440) };
}

async function portraitShine(url, dyed, signal) {
  const source = await image(url, signal);
  const ctx = buffer(source.naturalWidth, source.naturalHeight);
  ctx.drawImage(source, 0, 0);
  const pixels = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  return measurePortraitShine(pixels.data, pixels.width, dyed);
}

// The orbit and the moving fighters use the same camera passes, including
// native grooms and an explicitly shaved replacement for a preset beard.
async function headLayers(look, pitch, angle, sheet) {
  const { nativeTake, baseTake, face, hair, beard, id } = look;
  const cell = sheetFor(pitch, angle);
  if (nativeTake) return { face: await sheet(cell.name, 'native', nativeTake), cell };
  const frames = await Promise.all([
    baseTake ? sheet(cell.name, 'native', baseTake) : sheet(cell.name, 'heads', face),
    !baseTake && hair !== 'shaved' && sheet(cell.name, 'styles', hair),
    beard !== 'none' && sheet(cell.name, 'beards', id + '/' + beard),
  ]);
  return { face: frames[0], hair: frames[1], beard: frames[2], cell };
}

// The 10-degree ring is nearly level with the eyes. Its first sheet
// contains front, side and rear cameras, so no turn needs a download.
export async function profileHeadViews(fighter, look, signal, revision) {
  const hair = !look.nativeTake && !look.baseTake && athleteHeadPicture(fighter).hair;
  const [set, shine] = await Promise.all([
    headLayers(look, 10, 0, (key, group, style) =>
      image(profileAsset(group + '/' + style + '/' + key + '.webp', revision), signal)),
    hair ? portraitShine(hair.url, Boolean(look.color), signal).catch(() => null) : null,
  ]);
  signal.throwIfAborted();
  const views = buffer(3 * 416, 448), brush = buffer(416, 448);
  const portrait = look.nativeTake || look.baseTake ? buffer(260, 280) : buffer(416, 448);
  const scores = shine && new Uint16Array(416 * 448);
  const options = { ...look, shine, scores, transform: portraitSkin(fighter) };
  for (const [index, angle] of [0, 90, 165].entries()) {
    const shot = { pitch: 10, angle, name: '10-' + String(angle).padStart(3, '0') };
    set.cell = sheetFor(shot.pitch, angle);
    paintHead(portrait, brush, set, options, shot);
    views.drawImage(portrait.canvas, index * 416, 0, 416, 448);
  }
  return { id: look.id, canvas: views.canvas, crown: crowns[look.id]['10-000'][0] };
}

export async function profileStudio(fighter, look, artwork, signal, hairUrl) {
  const { id, jacket, pants, belt, stripes, emblem, capturedHead } = look;
  const [photo, badge, shine, projection] = await Promise.all([
    artwork(), emblem !== 'none' && image(emblemAssets[emblem], signal),
    hairUrl && !look.nativeTake && !look.baseTake && !capturedHead
      ? portraitShine(hairUrl, Boolean(look.color), signal).catch(() => null) : null,
    hasFeminineBody(id) ? jacketFit(fighter, signal) : null,
  ]);
  signal.throwIfAborted();
  const colors = {
    jacket: rgb(jacket), pants: rgb(pants), belt: rgb(belt), stripes,
    skin: wrist(photo), badge: badgePixels(badge, jacket),
  };
  const fit = projection && portraitCloth(projection, photo, colors.jacket);
  const plate = buffer(1, 1440);
  const portrait = look.nativeTake || look.baseTake ? buffer(260, 280) : buffer(416, 448);
  const brush = buffer(416, 448);
  const scores = shine && new Uint16Array(brush.canvas.width * brush.canvas.height);
  const options = { ...look, shine, scores, transform: portraitSkin(fighter) };
  let lining;
  const cache = new Map();
  function sheet(key, group, style) {
    const url = profileAsset(group + '/' + style + '/' + key + '.webp');
    if (!cache.has(url)) {
      const request = image(url, signal);
      cache.set(url, request);
      request.catch(() => { if (cache.get(url) === request) cache.delete(url); });
      if (cache.size > 6) cache.delete(cache.keys().next().value);
    }
    return cache.get(url);
  }
  return {
    async load(name) {
      const pitch = Number(name.slice(0, -4));
      const plate = image(profileAsset('cloth/' + name + '.webp'), signal);
      if (capturedHead) {
        const [base, original] = await Promise.all([plate, image(root + 'cameron/' + name + '.webp', signal)]);
        return { plate: base, original };
      }
      const [base, head] = await Promise.all([plate, headLayers(look, pitch, Number(name.slice(-3)), sheet)]);
      return { plate: base, ...head };
    },
    compose(set, shot) {
      const crop = crops[shot.pitch];
      dress(plate, set.plate, shot, colors, fit);
      if (set.original) {
        // Retain the original head and studio lighting through wardrobe changes.
        // The opaque collar hides the bottom of this registered camera crop.
        const { width, height } = set.original;
        plate.globalCompositeOperation = 'destination-over';
        plate.drawImage(set.original, 0, 0, width, height * .24, 0, 0, crop.outWidth, crop.outHeight * .24);
        plate.globalCompositeOperation = 'source-over';
      } else {
        paintHead(portrait, brush, set, options, shot);
        lining = collarLining(plate, portrait.canvas, brush, shot);
      }
      return plate.canvas;
    },
    drawHead(ctx, shot, height) {
      if (capturedHead) return;
      if (lining) {
        ctx.save();
        ctx.translate(ctx.canvas.width / 2, 0);
        ctx.scale(height / 1440, height / 1440);
        ctx.fillStyle = '#19191b';
        ctx.fill(lining);
        ctx.restore();
      }
      positionHead(ctx, portrait.canvas, shot.pitch, height);
    },
  };
}
