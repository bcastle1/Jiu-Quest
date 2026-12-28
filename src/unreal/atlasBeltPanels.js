import { clampStripes } from '../beltProgress.js';

// Registered to the original camera, before each belt's light pass was
// packed into tiles. Each visible tail has a center and angle in degrees.
// Missing ends are hidden behind a hand, clothing or the fighter's body.
const tails = {
  // Greeting
  aa3f5b3f9807: [[617,688,-37], [1088,631,0]],
  '75dfccded75a': [[630,663,-39], [1083,671,-14]],
  c0c0b17017f9: [[652,637,-49], [1057,659,-5]],
  '4d32b8500248': [[681,595,-56], [1017,628,0]],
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
  bd10d5024de5: [[709,553,-63], [975,597,10]],
  '434a701daee7': [[699,574,-57], [983,609,4]],
  '859455e005bf': [[684,595,-55], [1012,623,-5]],
  d3bf510cc978: [[664,632,-53], [1033,639,0]],
  c0de1329ca42: [[631,662,-36], [1070,662,-10]],
  ef288ae32b5d: [null, [1108,657,-19]],
  '5db763232598': [[551,637,-40], [1111,658,-20]],
  d6b6ec5d4340: [[567,654,-40], [1118,667,-22]],
  // Muay Thai, front and side
  '971d5905bb12': [[656,664,-14], [1006,595,-28]],
  f42a1458f058: [[664,666,-10], [1006,595,-28]],
  '634b661d8ea9': [[661,652,-14], [1009,593,-28]],
  '40430015cb04': [[622,606,-18,16], [1004,593,-28]],
  '232ed1af56b6': [[547,617,0], [1077,622,-6,13]],
  '4e053b4e11a5': [[573,621,0], [1077,622,-6,13]],
  '5a9a52055ae5': [[545,605,0], [1079,619,-8,13]],
  ac4a271e011c: [[513,619,0], [1075,624,-6,13]],
};

export function paintAtlasBeltPanels(ctx, atlas, cast) {
  const pair = tails[atlas.url.match(/wardrobe-garments-(\w+)\.webp$/)?.[1]];
  if (!pair) return;
  pair.forEach((tail, i) => {
    if (!tail) return;
    const [cx, cy, angle, width = 30] = tail;
    const count = clampStripes(i ? cast.opponentBelt?.stripes ?? cast.opponent?.stripes
      : cast.fighterBelt?.stripes ?? cast.fighter?.stripes);
    for (const [sx, sy, x, y, w, h] of atlas.parts[i ? 'otherBelt' : 'leadBelt']) {
      if (cx + 30 < x || cx - 30 > x + w || cy + 30 < y || cy - 30 > y + h) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(sx, sy, w, h);
      ctx.clip();
      ctx.translate(sx + cx - x, sy + cy - y);
      ctx.rotate(angle * Math.PI / 180);
      ctx.fillStyle = '#121212';
      ctx.fillRect(-width / 2, -22, width, 44);
      ctx.fillStyle = '#f5e8d5';
      for (let j = 0; j < count; j++) ctx.fillRect(-width / 2, -18 + 10 * j, width, 6);
      ctx.restore();
    }
  });
}
