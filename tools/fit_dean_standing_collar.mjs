// Dean and the original athlete share the standing camera, body and garment.
// Register the original collar's back tip to Dean's wider nape, tapering the
// displacement to zero at the shoulder and front lapel. Base and jacket light
// are sampled together so the folded cloth still responds to every gi colour.
// Each point marks the rear tip of the stock white collar in the 1620 × 1080
// standing picture. Head overlays use the crop box recorded by the head builder.
const roles = {
  lead: {
    original: [555, 263], originalCrop: [500, 80], direction: 1,
    portrait: { anchor: [544, 247], across: 12, down: 9, fadeWidth: 75 },
  },
  other: {
    original: [1048, 223], originalCrop: [880, 40], direction: -1,
    portrait: { anchor: [1053, 229], across: 18, down: 14, fadeWidth: 48 },
  },
};

const portraitSequence = '/Game/StandingPortrait_20261205_v3final/LS_StandingReference';

function ramp(from, to, value) {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

function sample(layer, x, y, channel) {
  const {data, info} = layer;
  const ix = Math.floor(x), iy = Math.floor(y);
  const offset = (iy * info.width + ix) * 3 + channel;
  const row = info.width * 3;
  const fx = x - ix, fy = y - iy;
  const a = data[offset] * (1 - fx) + data[offset + 3] * fx;
  const b = data[offset + row] * (1 - fx) + data[offset + row + 3] * fx;
  return a * (1 - fy) + b * fy;
}

export async function fitDeanStandingCollar(sharp, role, fileNames, readHeadFile, readStandingFile, sequence, headBox) {
  const {direction, original, originalCrop, portrait} = roles[role];
  const fit = sequence === portraitSequence ? portrait : { anchor: original, across: 14, down: 6, fadeWidth: 48 };
  const [anchorX, anchorY] = fit.anchor;
  const [left, top] = headBox ?? originalCrop;
  const back = anchorX - left;
  const decode = async bytes => sharp(await bytes).raw().toBuffer({resolveWithObject: true});
  const nativeBase = await decode(readStandingFile('base.webp'));
  const nativeJacket = await decode(readStandingFile(role + '-jacket.webp'));
  const patch = [];
  for (let level = 171; level < 232; level++) {
    const y = anchorY - top + level - 183;
    for (let distance = -29; distance < 60; distance++) {
      const x = back + distance * direction;
      const displacement = ramp(fit.fadeWidth, 1, distance) * ramp(207, 185, level);
      const sx = left + x + direction * fit.across * displacement, sy = top + y + fit.down * displacement;
      const cloth = sample(nativeJacket, sx, sy, 1);
      // The additive jacket pass isolates just the garment at the skin edge.
      const insideBackTip = ramp(-1.5, 0.5, (sx - left - back) * direction);
      const coverage = ramp(12, 115, cloth) * insideBackTip * ramp(60, 52, distance)
        * ramp(171, 175, level) * ramp(232, 213, level);
      if (coverage < 1 / 255) continue;
      const rgb = layer => [0, 1, 2].map(c => sample(layer, sx, sy, c));
      patch.push({x, y, coverage, base: rgb(nativeBase), jacket: rgb(nativeJacket)});
    }
  }
  const edits = new Map();
  for (const name of fileNames) {
    const isBase = name === role + '-base-dean.webp';
    const isJacket = name === role + '-jacket-dean.webp';
    const isHead = name.startsWith(role + '-dean-');
    if (!isBase && !isJacket && !isHead) continue;
    const {data, info} = await decode(readHeadFile(name));
    let touched = false;
    for (const p of patch) {
      if (isHead) {
        const at = (p.y * info.width + p.x) * 4 + 3;
        const alpha = Math.round(data[at] * (1 - p.coverage));
        if (data[at] !== alpha) { data[at] = alpha; touched = true; }
      } else {
        const at = ((top + p.y) * info.width + left + p.x) * 3;
        const values = isBase ? p.base : p.jacket;
        for (let c = 0; c < 3; c++) {
          const value = Math.round(data[at + c] + (values[c] - data[at + c]) * p.coverage);
          if (data[at + c] !== value) { data[at + c] = value; touched = true; }
        }
      }
    }
    // Keep every decoded pixel outside this patch, including the other fighter.
    if (touched) edits.set(name, await sharp(data, {raw:info}).webp({lossless:true, effort:6}).toBuffer());
  }
  return edits;
}
