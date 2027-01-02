// A tile stores the inverse of the fitted jacket's projection from each
// Unreal camera. R/G give pixel offsets sampled every eight pixels and B
// carries the change in cloth light. See tools/build_profile_jacket_fit.mjs.
export const grid = 128, stride = 8, columns = 12;
export const offsetScale = 2, lightScale = 512;
export const pitches = [0, -8, 10, 20, 30];

export function jacketTile(pitch, angle) {
  const ring = pitches.indexOf(pitch);
  const index = ring === 0 ? angle / 5 : 72 + (ring - 1) * 24 + angle / 15;
  return { x: (index % columns) * grid, y: Math.floor(index / columns) * grid };
}

// Decode before filtering. Weight coordinates by visibility so a hidden
// node cannot pull a crease across the arm or the opening under the elbow.
function foldTile(codes) {
  const uv = new Float32Array(codes.length);
  for (let i = 0; i < codes.length; i += 4) {
    const bits = codes[i+2], weight = (bits >> 4) / 15;
    uv[i] = (4 * codes[i] + (bits & 3)) * weight;
    uv[i+1] = (4 * codes[i+1] + ((bits >> 2) & 3)) * weight;
    uv[i+2] = weight;
  }
  return uv;
}

// Sample the assembled jacket, including its emblem, sleeve seams and belt,
// in a single pass. Leave the head and the mat in the original camera.
export function fitJacket(ctx, original, { tile: readTile, fabric, cloth }, shot) {
  const { width, height, data: src } = original;
  const { x, y } = jacketTile(shot.pitch, shot.angle);
  const tile = readTile(x, y);
  const uv = foldTile(readTile(x + columns * grid, y));
  const result = ctx.createImageData(width, height);
  const dest = result.data;
  const first = 128, end = grid * stride - stride;
  dest.set(src.subarray(0, first * width * 4));
  dest.set(src.subarray(end * width * 4), end * width * 4);
  for (let row = first; row < end; row++) {
    const gy = row / stride, top = Math.floor(gy), v = gy - top;
    for (let col = 0; col < width; col++) {
      const gx = Math.min(grid - 1, (col + (grid * stride - width) / 2) / stride);
      const left = Math.min(grid - 2, Math.floor(gx)), u = gx - left;
      const k = 4 * (top * grid + left), h = k + 4 * grid;
      const a = (1 - u) * (1 - v), b = u * (1 - v), c = (1 - u) * v, d = u * v;
      const sx = col + (tile[k]*a + tile[k+4]*b + tile[h]*c + tile[h+4]*d - 128) / offsetScale;
      const sy = row + (tile[k+1]*a + tile[k+5]*b + tile[h+1]*c + tile[h+5]*d - 128) / offsetScale;
      const ix = Math.floor(sx), iy = Math.floor(sy);
      if (ix < 0 || ix >= width - 1) continue;
      const p = (iy * width + ix) * 4, q = p + 4 * width;
      if (!(src[p+3] | src[p+7] | src[q+3] | src[q+7])) continue;
      const tx = sx - ix, ty = sy - iy;
      // Premultiply before sampling so the mat does not show a dark fringe.
      const tl = (1-tx) * (1-ty) * src[p+3], tr = tx * (1-ty) * src[p+7];
      const bl = (1-tx) * ty * src[q+3], br = tx * ty * src[q+7];
      const alpha = tl + tr + bl + br;
      if (alpha < .5) continue;
      const gain = 1 + (tile[k+2]*a + tile[k+6]*b + tile[h+2]*c + tile[h+6]*d - 128) / lightScale;
      const i = (row * width + col) * 4;
      for (let channel = 0; channel < 3; channel++) {
        dest[i+channel] = gain * (src[p+channel]*tl + src[p+4+channel]*tr
          + src[q+channel]*bl + src[q+4+channel]*br) / alpha;
      }
      dest[i+3] = alpha;

      const fabricMask = (cloth[p >> 2]*tl + cloth[(p >> 2)+1]*tr
        + cloth[q >> 2]*bl + cloth[(q >> 2)+1]*br) / alpha;
      if (!fabricMask) continue;
      const visible = uv[k+2]*a + uv[k+6]*b + uv[h+2]*c + uv[h+6]*d;
      if (visible < .03) continue;
      const fx = (uv[k]*a + uv[k+4]*b + uv[h]*c + uv[h+4]*d) / visible;
      const fy = (uv[k+1]*a + uv[k+5]*b + uv[h+1]*c + uv[h+5]*d) / visible;
      const l = Math.floor(fx), t = Math.floor(fy);
      const f = (t * 900 + l) * 4, g = f + 900 * 4;
      const rx = fx - l, ry = fy - t;
      const nw = (1-rx) * (1-ry), ne = rx * (1-ry), sw = (1-rx) * ry, se = rx * ry;
      const confidence = fabric[f+3]*nw + fabric[f+7]*ne + fabric[g+3]*sw + fabric[g+7]*se;
      const mix = visible * fabricMask * confidence / (255 * 255);
      for (let channel = 0; channel < 3; channel++) {
        const value = fabric[f+channel]*nw + fabric[f+4+channel]*ne
          + fabric[g+channel]*sw + fabric[g+4+channel]*se;
        dest[i+channel] += mix * (value - dest[i+channel]);
      }
    }
  }
  ctx.putImageData(result, 0, 0);
}
