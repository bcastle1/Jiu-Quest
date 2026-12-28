// The legacy Leg Hook draft has fixed blue belts. Each row locates the
// stripe-bearing tail in the registered 1280 × 720 film, from the upper
// to the lower edge of the rank panel. The last field is the half-width.
// Keep the two visible runs separate where the white jacket hides the ends.
const navy = {
  30: [783, 313, 786, 328, 3], 31: [785, 313, 788, 332, 3],
  32: [787, 313, 790, 333, 4], 33: [788, 311, 792, 332, 5],
  34: [788, 310, 793, 331, 5], 35: [790, 308, 794, 329, 6],
  36: [791, 307, 796, 328, 6], 37: [792, 307, 797, 328, 6],
  38: [794, 307, 800, 328, 6], 39: [799, 307, 803, 328, 5],
  40: [803, 307, 808, 328, 5], 41: [808, 308, 812, 329, 5],
  42: [812, 309, 817, 330, 5], 43: [816, 309, 821, 330, 5],
  44: [820, 309, 825, 330, 6], 45: [823, 309, 828, 330, 6],
  46: [828, 311, 833, 332, 7], 47: [834, 314, 840, 335, 7],
  48: [842, 316, 848, 337, 6], 49: [851, 319, 857, 340, 6],
  50: [859, 321, 864, 341, 6], 51: [864, 323, 869, 342, 6],
  52: [870, 323, 872, 343, 5], 53: [881, 322, 881, 340, 5],
  54: [894, 320, 892, 339, 5], 55: [909, 316, 907, 336, 5],
  56: [847, 316, 840, 335, 3], 57: [819, 319, 811, 335, 3],
  58: [811, 327, 803, 343, 5], 59: [812, 337, 803, 352, 5],
  60: [826, 345, 815, 361, 5],
  64: [957, 410, 951, 430, 5], 65: [963, 408, 956, 428, 5],
  66: [973, 404, 968, 425, 3], 67: [976, 399, 975, 419, 3],
  68: [980, 389, 979, 410, 3], 69: [979, 381, 979, 402, 4],
  70: [974, 377, 971, 398, 5], 71: [956, 378, 953, 399, 5],
  72: [934, 382, 925, 402, 6], 73: [898, 397, 889, 417, 6],
  74: [869, 407, 860, 427, 6], 75: [847, 426, 840, 446, 6],
  76: [820, 449, 815, 469, 5], 77: [790, 469, 782, 490, 4],
  78: [751, 485, 744, 504, 5],
};

const white = {
  56: [925, 339, 922, 358, 4], 57: [949, 370, 945, 390, 3],
  58: [957, 377, 952, 398, 3], 59: [953, 379, 947, 400, 3],
  60: [935, 380, 925, 399, 3],
};

function paintTail(ctx, [x, y, endX, endY, radius]) {
  const left = Math.min(x, endX) - radius, top = y - radius;
  const dx = endX - x, dy = endY - y, length = Math.hypot(dx, dy);
  const pixels = ctx.getImageData(left, top, Math.abs(dx) + radius * 2, dy + radius * 2);
  const { data, width, height } = pixels;
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const u = i + left + .5 - x, v = j + top + .5 - y;
    const along = (u * dx + v * dy) / length;
    if (along < 0 || along > length || Math.abs(u * dy - v * dx) > radius * length) continue;
    const p = (j * width + i) * 4;
    const r = data[p], g = data[p + 1], b = data[p + 2];
    // The narrow strip can be partly covered by a sleeve or leg. Preserve
    // the occluder, the navy gi, and the shading of the exposed blue cloth.
    const coverage = Math.min(1, (b - 45) / 20, (b - r - 36) / 18, (b - g - 17) / 14, (g - r - 4) / 10);
    if (coverage <= 0) continue;
    const shade = b * .14;
    for (let c = p; c < p + 3; c++) data[c] += (shade - data[c]) * coverage;
  }
  ctx.putImageData(pixels, left, top);
}

export function paintLegHookBelts(ctx, frame) {
  if (navy[frame]) paintTail(ctx, navy[frame]);
  if (white[frame]) paintTail(ctx, white[frame]);
}
