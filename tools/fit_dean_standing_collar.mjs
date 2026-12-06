// Dean and the original athlete share the standing camera, body and garment.
// Register the original collar's back tip to Dean's wider nape, tapering the
// displacement to zero at the shoulder and front lapel. Base and jacket light
// are sampled together so the folded cloth still responds to every gi colour.
const roles = {
  lead: { left: 500, top: 80, back: 55, direction: 1 },
  other: { left: 880, top: 40, back: 168, direction: -1 },
};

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

export async function fitDeanStandingCollar(sharp, role, fileNames, readHeadFile, readStandingFile) {
  const {left, top, back, direction} = roles[role];
  const decode = async bytes => sharp(await bytes).raw().toBuffer({resolveWithObject: true});
  const nativeBase = await decode(readStandingFile('base.webp'));
  const nativeJacket = await decode(readStandingFile(role + '-jacket.webp'));
  const patch = [];
  for (let y = 171; y < 232; y++) {
    for (let distance = -29; distance < 60; distance++) {
      const x = back + distance * direction;
      const displacement = ramp(48, 1, distance) * ramp(207, 185, y);
      const sx = left + x + direction * 14 * displacement, sy = top + y + 6 * displacement;
      const cloth = sample(nativeJacket, sx, sy, 1);
      // The additive jacket pass isolates just the garment at the skin edge.
      const insideBackTip = ramp(-1.5, 0.5, (sx - left - back) * direction);
      const coverage = ramp(12, 115, cloth) * insideBackTip * ramp(60, 52, distance)
        * ramp(171, 175, y) * ramp(232, 213, y);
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
