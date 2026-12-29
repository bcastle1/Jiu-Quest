import { clampStripes } from '../beltProgress.js';

// Registered to the original camera, before each belt's light pass was
// packed into tiles. Each visible tail has a center and angle in degrees.
// Missing ends are hidden behind a hand, clothing or the fighter's body.
const tails = {
  // Greeting
  aa3f5b3f9807: [[617,688,-37], [1088,631,0]],
  '75dfccded75a': [[630,663,-39], [1083,671,-14]],
  c0c0b17017f9: [[652,637,-49], [1057,659,-5]],
  '4d32b8500248': [[681,595,-56,34], [1017,628,0,30]],
  '6c27514c746c': [[695,567,-62], [989,610,-7]],
  '827d55604fce': [[707,534,-70], [966,591,14]],
  '93dd98022d56': [[705,534,-70], [968,590,14]],
  '3d716e3fc9d8': [[693,541,-63], [980,595,14]],
  '94fae3d1be4f': [[687,546,-61], [986,599,10]],
  a2ee63dda148: [[691,549,-62], [985,601,10]],
  d45537adad8a: [[692,548,-62], [985,599,10]],
  '4a3c9c087ec0': [[696,548,-62], [982,597,10]],
  d33a9891ad64: [[702,547,-64], [977,596,12]],
  '731de36559ae': [[707,547,-64], [973,595,12]],
  '347a2571d133': [[709,547,-64], [971,595,12]],
  c393892d10fa: [[710,548,-64], [971,595,12]],
  bd10d5024de5: [[709,553,-63], [974,597,10,30]],
  '434a701daee7': [[699,574,-57], [983,609,4]],
  '859455e005bf': [[684,595,-55], [1012,623,-5,31]],
  d3bf510cc978: [[664,632,-53,46], [1033,639,0,28]],
  c0de1329ca42: [[631,662,-36], [1070,662,-10,24]],
  ef288ae32b5d: [null, [1110,656,-25,26]],
  '5db763232598': [[551,637,-40], [1113,657,-25,26]],
  d6b6ec5d4340: [[567,654,-40], [1118,667,-25,27]],
  // Muay Thai, front and side
  '971d5905bb12': [[656,664,-14,27], [1006,595,-28,28]],
  f42a1458f058: [[664,666,-10,32], [1006,595,-28,28]],
  '634b661d8ea9': [[661,652,-14,30], [1009,593,-28,28]],
  '40430015cb04': [[615,608,-18,27], [1004,593,-28,28]],
  '232ed1af56b6': [[547,617,0], [1076,622,-6,17]],
  '4e053b4e11a5': [[573,621,0], [1076,622,-6,17]],
  '5a9a52055ae5': [[545,605,0,32], [1079,619,-14,18]],
  ac4a271e011c: [[513,619,0], [1075,624,-6,13]],
};

export function paintAtlasBeltPanels(ctx, atlas, cast) {
  const pair = tails[atlas.url.match(/wardrobe-garments-(\w+)\.webp$/)?.[1]];
  if (!pair) return;
  pair.forEach((tail, i) => {
    if (!tail) return;
    const [cx, cy, angle, width = i ? 32 : 40] = tail;
    const bottom = 54; // measured from the center of the tape, beyond the longest tip
    const radius = Math.hypot(width / 2, bottom);
    const count = clampStripes(i ? cast.opponentBelt?.stripes ?? cast.opponent?.stripes
      : cast.fighterBelt?.stripes ?? cast.fighter?.stripes);
    for (const [sx, sy, x, y, w, h] of atlas.parts[i ? 'otherBelt' : 'leadBelt']) {
      if (cx + radius < x || cx - radius > x + w || cy + radius < y || cy - radius > y + h) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(sx, sy, w, h);
      ctx.clip();
      ctx.translate(sx + cx - x, sy + cy - y);
      ctx.rotate(angle * Math.PI / 180);
      ctx.fillStyle = '#121212';
      // Keep the tape registered. Extend its black backing beyond the
      // swinging hem before the light mask clips it to the belt.
      ctx.fillRect(-width / 2, -22, width, 22 + bottom);
      ctx.fillStyle = '#f5e8d5';
      for (let j = 0; j < count; j++) ctx.fillRect(-width / 2, -18 + 10 * j, width, 6);
      ctx.restore();
    }
  });
}
