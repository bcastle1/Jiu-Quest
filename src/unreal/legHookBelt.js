import { clampStripes } from '../beltProgress.js';
import { beltColors } from '../data/curriculum.js';

// Leg Hook Takedown, fighter-side-6d8c6cbcf295.mp4 and its frame-zero
// poster. Visible belt bounds [left, top, right, bottom] for the white gi,
// then the navy gi. Registered at 1280 × 720 from the paired belt meshes
// and the visible blue cloth in each of the 99 frames, including the turn
// where the two waists cross. When the rival's belt passes behind the
// player's waist, the optional final value marks their diagonal seam (x+y).
const belts = [
  [712, 264, 774, 298,  766, 252, 860, 284], // 0
  [712, 264, 775, 298,  768, 250, 860, 282],
  [712, 264, 776, 298,  770, 250, 862, 284],
  [714, 264, 776, 298,  770, 250, 862, 286],
  [714, 264, 776, 298,  770, 250, 862, 288],
  [714, 264, 776, 298,  770, 250, 862, 286],
  [714, 264, 776, 298,  770, 250, 862, 288],
  [712, 264, 774, 296,  768, 250, 860, 286],
  [710, 264, 772, 296,  766, 250, 858, 286],
  [708, 264, 770, 294,  764, 250, 856, 284],
  [704, 264, 768, 292,  762, 248, 856, 288], // 10
  [700, 264, 766, 292,  760, 248, 854, 288],
  [698, 264, 762, 290,  756, 248, 850, 288],
  [696, 264, 758, 290,  752, 250, 846, 286],
  [692, 264, 755, 290,  748, 252, 842, 282],
  [690, 264, 753, 290,  746, 252, 840, 282],
  [688, 264, 751, 290,  746, 252, 836, 284],
  [688, 256, 750, 290,  750, 254, 834, 282],
  [686, 256, 749, 290,  749, 254, 834, 286],
  [686, 260, 749, 290,  749, 256, 834, 288],
  [688, 260, 749, 292,  749, 256, 832, 290], // 20
  [688, 260, 751, 292,  751, 256, 834, 292],
  [690, 260, 753, 292,  753, 256, 836, 292],
  [692, 260, 755, 292,  755, 256, 840, 292],
  [694, 262, 757, 292,  757, 256, 844, 290],
  [696, 262, 759, 292,  759, 256, 848, 290],
  [698, 260, 761, 292,  761, 254, 852, 290],
  [698, 260, 763, 290,  763, 254, 856, 296],
  [700, 260, 764, 290,  764, 254, 860, 300],
  [702, 260, 766, 290,  766, 254, 862, 306],
  [702, 260, 769, 290,  769, 254, 864, 333], // 30
  [704, 260, 771, 290,  771, 252, 866, 347],
  [704, 264, 772, 294,  772, 252, 868, 347],
  [704, 264, 773, 296,  773, 252, 870, 347],
  [706, 270, 774, 298,  774, 250, 870, 347],
  [706, 268, 775, 300,  775, 250, 872, 347],
  [708, 270, 777, 302,  777, 250, 874, 347],
  [710, 272, 779, 302,  779, 250, 874, 347],
  [710, 266, 781, 302,  781, 250, 876, 347],
  [712, 266, 783, 302,  783, 250, 878, 347],
  [716, 270, 786, 300,  786, 250, 880, 347], // 40
  [718, 266, 789, 300,  789, 250, 884, 347],
  [722, 266, 793, 302,  793, 251, 888, 347],
  [726, 270, 798, 302,  798, 252, 892, 347],
  [732, 268, 803, 306,  803, 250, 898, 347],
  [736, 258, 812, 310,  812, 252, 904, 347],
  [742, 260, 820, 314,  820, 254, 910, 347],
  [748, 260, 828, 316,  828, 258, 916, 347],
  [756, 262, 835, 320,  835, 260, 924, 347],
  [764, 264, 843, 324,  843, 264, 930, 347],
  [772, 268, 853, 326,  853, 266, 938, 347], // 50
  [782, 274, 860, 328,  860, 268, 946, 347],
  [792, 274, 869, 328,  869, 270, 950, 347],
  [802, 268, 887, 334,  887, 274, 954, 304],
  [814, 264, 899, 334,  899, 278, 956, 310],
  [826, 264, 912, 372,  912, 286, 954, 318],
  [852, 269, 940, 387,  822, 284, 852, 345],
  [866, 294, 961, 407,  806, 278, 889, 342, 1183],
  [874, 306, 970, 412,  795, 284, 890, 357, 1202],
  [874, 313, 968, 415,  796, 294, 890, 358, 1200],
  [864, 302, 955, 412,  809, 340, 830, 370], // 60
  [842, 282, 928, 330,  926, 340, 950, 368],
  [826, 270, 912, 324,  928, 342, 970, 374],
  [814, 266, 900, 322,  919, 346, 984, 380],
  [804, 266, 888, 328,  910, 348, 988, 436],
  [796, 270, 880, 330,  902, 348, 982, 442],
  [790, 278, 872, 336,  892, 342, 982, 436],
  [782, 286, 864, 338,  888, 332, 982, 430],
  [774, 294, 856, 346,  886, 322, 986, 424],
  [768, 302, 846, 368,  888, 314, 986, 414],
  [760, 310, 836, 406,  884, 310, 980, 412], // 70
  [754, 317, 828, 428,  872, 312, 966, 414],
  [748, 322, 824, 428,  864, 318, 946, 424],
  [748, 326, 818, 380,  836, 334, 912, 434],
  [740, 328, 814, 380,  812, 344, 882, 442],
  [734, 328, 803, 382,  803, 362, 858, 454],
  [734, 324, 810, 374,  780, 386, 830, 480],
  [730, 320, 810, 370,  752, 402, 800, 500],
  [728, 316, 810, 370,  728, 422, 772, 524],
  [728, 314, 814, 364,  678, 420, 752, 488],
  [730, 314, 816, 358,  676, 424, 728, 496], // 80
  [732, 316, 822, 368,  676, 426, 700, 506],
  [732, 320, 824, 376,  684, 428, 702, 450],
  [732, 328, 826, 382,  606, 428, 707, 454],
  [732, 334, 826, 390,  606, 428, 712, 458],
  [730, 342, 824, 396,  598, 430, 716, 458],
  [728, 348, 822, 404,  604, 432, 716, 452],
  [722, 354, 818, 410,  696, 434, 714, 452],
  [716, 358, 812, 418,  696, 436, 712, 452],
  [708, 360, 806, 416,  690, 434, 708, 452],
  [700, 362, 798, 422,  684, 434, 704, 452], // 90
  [690, 362, 788, 420,  676, 432, 698, 450],
  [678, 360, 776, 418,  628, 426, 692, 450],
  [666, 358, 762, 412,  620, 428, 684, 450],
  [652, 356, 748, 412,  616, 432, 672, 458],
  [640, 354, 734, 408,  596, 432, 710, 464],
  [628, 352, 718, 406,  592, 444, 715, 502],
  [620, 352, 696, 416,  592, 438, 720, 504],
  [610, 352, 672, 382,  658, 420, 720, 506],
];

const colors = Object.fromEntries(Object.entries(beltColors).map(([belt, hex]) =>
  [belt, hex.slice(1).match(/../g).map(channel => parseInt(channel, 16))]));

// Centerlines of visible rank panels from the top edge to the lower
// edge, followed by half-width. Omit the runs hidden by the jackets.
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
  52: [870, 323, 872, 343, 5],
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
  // Part of the end reappears almost edge-on during the landing.
  92: [638, 427, 627, 434, 3], 93: [636, 431, 624, 438, 3],
  94: [636, 436, 622, 444, 4], 95: [635, 444, 620, 450, 4],
  96: [635, 447, 620, 453, 4],
};

const white = {
  56: [925, 339, 922, 358, 4], 57: [948, 376, 944, 396, 3],
  58: [957, 381, 952, 402, 3], 59: [953, 382, 947, 403, 3],
  60: [935, 380, 925, 399, 3],
};

function fabric(rank, tail) {
  const color = colors[rank?.belt] ?? colors.blue;
  if (!tail) return { color };
  const [x, y, endX, endY, radius] = tail;
  const dx = endX - x, dy = endY - y;
  return { color, x, y, dx, dy, radius, length: Math.hypot(dx, dy), count: clampStripes(rank?.stripes) };
}

const black = [18, 18, 18];
const tape = [245, 232, 213];

function tint(material, x, y) {
  if (!material.length) return material.color;
  const { dx, dy, length, radius, count } = material;
  const u = x + .5 - material.x, v = y + .5 - material.y;
  if (Math.abs(u * dy - v * dx) > radius * length) return material.color;
  const along = (u * dx + v * dy) / (length * length);
  if (along < 0 || along > 1) return material.color;
  // Match the 4-unit margin, 6-unit tape and 4-unit gap in the stills.
  const stripe = along * 44 - 4;
  return stripe >= 0 && stripe < count * 10 && stripe % 10 < 6 ? tape : black;
}

// A weak blue edge must touch a strongly saturated part of the belt.
// Test the untouched source so the result does not depend on scan order.
function nearBelt(source, x, y, width, height) {
  for (let j = Math.max(0, y - 3); j <= Math.min(y + 3, height - 1); j++) {
    for (let i = Math.max(0, x - 3); i <= Math.min(x + 3, width - 1); i++) {
      const p = 4 * (j * width + i);
      const r = source[p], g = source[p+1], b = source[p+2];
      if (b - r > 65 && b - g > 32 && g - r > 10) return true;
    }
  }
  return false;
}

export function paintLegHookBelts(ctx, frame, playerRank, opponentRank) {
  const bounds = belts[frame];
  if (!bounds) return;
  const [wx, wy, wr, wb, nx, ny, nr, nb, seam = 0] = bounds;
  const left = Math.min(wx, nx), top = Math.min(wy, ny);
  const pixels = ctx.getImageData(left, top, Math.max(wr, nr) - left, Math.max(wb, nb) - top);
  const { data, width, height } = pixels;
  const source = data.slice();
  const player = fabric(playerRank, white[frame]);
  const opponent = fabric(opponentRank, navy[frame]);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const x = i + left, y = j + top;
    const inWhite = x >= wx && x < wr && y >= wy && y < wb && x + y >= seam;
    const inNavy = x >= nx && x < nr && y >= ny && y < nb;
    const p = (j * width + i) * 4;
    const r = data[p], g = data[p + 1], b = data[p + 2];
    // Keep hands, jacket folds and the dark navy gi in front of the belt.
    if (b - r < 9 || b - g < 4 || g < r - 2 || (!inWhite && b < 53)) continue;
    const key = Math.min(1, (b - 55) / 19, (b - r - 46) / 24, (b - g - 24) / 16, (g - r - 6) / 10);
    if ((key <= 0 || (!inWhite && !inNavy)) && !nearBelt(source, i, j, width, height)) continue;
    // The video shares chroma across pixels. Blend edge dye against the
    // filmed brightness, never against the old blue pigment. On neighboring
    // jacket pixels restore only the brightness, without extending the dye.
    const color = tint(inWhite ? player : opponent, x, y);
    const shade = Math.min(1, .22 + (b - .67 * r) / 200);
    const luma = .30 * r + .59 * g + .11 * b;
    const coverage = inWhite || inNavy
      ? Math.max(key, 0, Math.min(1, (b - r - 22) / 43, (b - 40) / 32, (185 - luma) / 90)) : 0;
    for (let c = 0; c < 3; c++) data[p+c] = luma + (color[c] * shade - luma) * coverage;
  }
  ctx.putImageData(pixels, left, top);
}
