import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial, ShapeUtils, Vector2 } from 'three';

// Sign lettering uses cut metal silhouettes. No DOM, atlas or font requests
// are needed, including when the triangles go to the Unreal stage.
const letters = {
  A: '0,0 2,10 5,10 7,0 5,0 4.6,2 2.4,2 2,0|2.8,4 4.2,4 3.5,8',
  C: '0,1.5 0,8.5 1.5,10 5,10 6.5,8.5 6.5,6.8 4.5,6.8 4.5,8 2,8 2,2 4.5,2 4.5,3.2 6.5,3.2 6.5,1.5 5,0 1.5,0',
  E: '0,0 0,10 6,10 6,8 2,8 2,6 5,6 5,4 2,4 2,2 6,2 6,0',
  G: '0,1.5 0,8.5 1.5,10 5,10 6.5,8.5 6.5,7 4.5,7 4.5,8 2,8 2,2 4.5,2 4.5,4 3.2,4 3.2,5.7 6.5,5.7 6.5,1.5 5,0 1.5,0',
  H: '0,0 0,10 2,10 2,6 5,6 5,10 7,10 7,0 5,0 5,4 2,4 2,0',
  I: '0,0 0,10 2.3,10 2.3,0',
  J: '0,0 0,2 2,2 3,3 3,8 1,8 1,10 5.3,10 5.3,2 3.3,0',
  M: '0,0 0,10 2.4,10 4,5.7 5.6,10 8,10 8,0 6,0 6,6 4.5,2 3.5,2 2,6 2,0',
  N: '0,0 0,10 2,10 5,4 5,10 7,10 7,0 5,0 2,6 2,0',
  O: '0,1.5 0,8.5 1.5,10 5.5,10 7,8.5 7,1.5 5.5,0 1.5,0|2,2 5,2 5,8 2,8',
  Q: '0,1.5 0,8.5 1.5,10 5.5,10 7,8.5 7,1.5 6.3,.8 7.6,-1 5,-1 4.3,0 1.5,0|2.2,2.4 4.8,2.4 4.8,7.6 2.2,7.6',
  R: '0,0 0,10 5.2,10 6.5,8.7 6.5,5 5,3.7 7,0 4.5,0 2.7,3.5 2,3.5 2,0|2,5.4 4.5,5.4 4.5,8 2,8',
  S: '0,1.5 0,3 2.2,3 2.2,2 4.5,2 4.5,3.9 1.4,4.5 0,5.8 0,8.6 1.4,10 5.3,10 6.7,8.6 6.7,7 4.5,7 4.5,8 2.2,8 2.2,6.1 5.3,5.5 6.7,4.2 6.7,1.4 5.3,0 1.5,0',
  T: '0,8 0,10 7,10 7,8 4.6,8 4.6,0 2.4,0 2.4,8',
  U: '0,1.5 0,10 2.2,10 2.2,2.2 4.8,2.2 4.8,10 7,10 7,1.5 5.5,0 1.5,0',
};
const ink = 0x141c25, bronze = 0x93663b, gold = 0xecc177, pearl = 0xfff3d4;
const oak = 0x9a5934, cedar = 0x693822, walnut = 0x392421;
const { PI, sin, cos, max, min } = Math;

export function createLobbyRoom() {
  const positions = [], colors = [], indices = [];
  const dye = new Color();
  let rightX = 1, rightZ = 0;
  // The local +Z axis faces the room from each wall.
  function wall(x, z) {
    rightX = x;
    rightZ = z;
  }
  function vertex(x, y, z, rgb, light = 1) {
    positions.push(x * rightX - z * rightZ, y, x * rightZ + z * rightX);
    dye.setHex(rgb).multiplyScalar(light);
    colors.push(dye.r, dye.g, dye.b);
  }
  function quad(a, b, c, d, color, bottom = 1, top = bottom) {
    const i = positions.length / 3;
    // Collapse cap centres into a fan, avoiding zero-area triangles and
    // undefined normals on the circular trim and the trophy bases.
    const base = a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2];
    const tip = c[0] !== d[0] || c[1] !== d[1] || c[2] !== d[2];
    vertex(...a, color, bottom);
    if (base) vertex(...b, color, bottom);
    vertex(...c, color, top);
    if (tip) vertex(...d, color, top);
    indices.push(i, i + 1, i + 2);
    if (base && tip) indices.push(i, i + 2, i + 3);
  }
  function box(x, y, z, w, h, d, color, light = 1) {
    const l = x - w / 2, r = x + w / 2, b = y - h / 2, t = y + h / 2;
    const f = z + d / 2, k = z - d / 2;
    const a = [l,b,f], e = [r,b,f], c = [r,t,f], g = [l,t,f];
    const p = [l,b,k], q = [r,b,k], u = [r,t,k], v = [l,t,k];
    quad(a,e,c,g,color, light * .79, light);
    quad(q,p,v,u,color, light * .79, light);
    quad(e,q,u,c,color, light * .71, light * .9);
    quad(p,a,g,v,color, light * .71, light * .9);
    quad(g,c,u,v,color, light * 1.13);
    quad(p,q,e,a,color, light * .62);
  }
  function panel(x, y, z, w, h, color, low = 1, high = low) {
    const l = x - w / 2, r = x + w / 2, b = y - h / 2, t = y + h / 2;
    quad([l,b,z], [r,b,z], [r,t,z], [l,t,z], color, low, high);
  }
  function word(text, x, y, z, width, height, color, slant = .18, tracking = 1.35) {
    const glyphs = [...text].map(letter => {
      if (letter === ' ') return { advance: 4 };
      const [path, ...holes] = letters[letter].split('|').map(ring => ring.split(' ').map(pair => {
        const [u,v] = pair.split(',').map(Number);
        return new Vector2(u,v);
      }));
      const faces = ShapeUtils.triangulateShape(path, holes);
      return { points: [...path, ...holes.flat()], faces, advance: max(...path.map(p => p.x)) + tracking };
    });
    const unit = width / (glyphs.reduce((total, g) => total + g.advance, 0) - tracking);
    let pen = x - width / 2;
    for (const [index, glyph] of glyphs.entries()) {
      const first = positions.length / 3;
      if (glyph.points) {
        for (const point of glyph.points) {
          vertex(pen + point.x * unit + slant * (point.y - 5) * height / 10, y + (point.y - 5) * height / 10,
            z, Array.isArray(color) ? color[Number(index >= 3)] : color, .8 + point.y * .037);
        }
        for (const [a,b,c] of glyph.faces) indices.push(first+a, first+b, first+c);
      }
      pen += glyph.advance * unit;
    }
  }
  // Turned profiles for the paper lanterns and trophy.
  function turned(x, y, z, profile, rgb, sides = 24) {
    for (let j = 1; j < profile.length; ++j) {
      const [r0,h0] = profile[j-1], [r,h,light = 1] = profile[j];
      const point = (angle, radius, height) => [x + sin(angle)*radius, y + height, z + cos(angle)*radius];
      for (let n = 0; n < sides; ++n) {
        const a = n*PI*2/sides, b = (n+1)*PI*2/sides;
        const tone = light * (.84 + .15 * cos(a + .65) + .08 * cos(4*a));
        quad(point(a,r0,h0), point(b,r0,h0), point(b,r,h), point(a,r,h), rgb, tone*.84, tone);
      }
    }
  }
  function circle(x, y, z, radius, thickness, color, segments = 64) {
    const point = (a,r) => [x + r*cos(a), y + r*sin(a), z];
    for (let i = 0; i < segments; i++) {
      const a = i*2*PI/segments, b = (i+1)*2*PI/segments;
      quad(point(a,radius), point(b,radius), point(b,radius-thickness), point(a,radius-thickness), color);
    }
  }
  function crest(x, y, z, r, color) {
    circle(x,y,z,r,r*.05,color);
    word('JQ',x,y,z,r*1.33,r*.96,color,.18,.8);
  }

  // Tatami with narrow stitched joints and light falling in from the sides.
  box(0,-4,0,1804,6,1704,0x111820);
  for (let i = -9; i < 9; i++) {
    for (let j = -8; j <= 8; j++) {
      const x = i*100, z = j*100;
      const rim = i < -7 || i >= 7 || Math.abs(j) >= 7;
      const floor = rim ? 0x25313f : (i+j)%2 ? 0x455d70 : 0x40576a;
      const start = positions.length / 3;
      for (let row=0;row<=4;row++) for (let col=0;col<=4;col++) {
        const u = x+.12+col*24.94, v = z+49.88-row*24.94;
        const lateral = Math.abs(u), depth = Math.abs(v);
        const light = Math.exp(-(((lateral-690)/145)**2)) * (.66+.34*cos(v*.019));
        const center = Math.exp(-(u*u + v*v)/175000);
        const edge = min(812-lateral, 764-depth);
        const desk = Math.hypot(max(lateral-245,0),max(Math.abs(v+580)-45,0));
        const shadow = .22+.78*min(1,max(0,edge)/76) * (1 - Math.exp(-desk/41));
        const seam = row*col === 0 || row === 4 || col === 4;
        vertex(u,0,v,floor,(.64 + .8*center + .54*light) * shadow * (seam ? .94 : 1));
        colors[colors.length-3] *= 1 + light*1.5;
        colors[colors.length-2] *= 1 + light*.26;
        if (row && col) {
          const a = start + row*5 + col;
          indices.push(a-6,a-5,a, a-6,a,a-1);
        }
      }
    }
  }
  function line(x,z,w,d,color) {
    const a = x-w/2, b = x+w/2, c = z-d/2, e = z+d/2;
    quad([a,.28,e],[b,.28,e],[b,.28,c],[a,.28,c],color);
  }
  for (const side of [-1,1]) {
    line(700*side,0,4,1304,bronze);
    line(0,650*side,1404,4,bronze);
  }
  function floorRing(radius, weight, rgb, skip = 0) {
    const point = (a,r) => [sin(a)*r,.35,cos(a)*r];
    for(let i=0;i<128;i++) {
      if (skip && i%32 < skip) continue;
      const a = (i - skip/2)*PI/64, b = a + PI/64;
      quad(point(a,radius),point(b,radius),point(b,radius-weight),point(a,radius-weight),rgb);
    }
  }
  floorRing(305, 2.4, 0x81939e);
  floorRing(295, 6, 0xc4a06a, 5);
  for (let n=0;n<4;n++) {
    wall(cos(n*PI/2),sin(n*PI/2));
    for (const x of [-15,0,15]) line(x,291,7,16,gold);
  }
  wall(1,0);
  for (const dir of [-1,1]) {
    line(90*dir,0,6,72,0xb3bfc5);
    line(660*dir,0,3,82,bronze);
    line(660*dir,0,10,3,gold);
  }
  // Brass inlaid chevrons point to the scoreboard on the east wall.
  for (const x of [588,610]) {
    quad([x,.35,0],[x-16,.35,31],[x-7,.35,31],[x+9,.35,0],gold);
    quad([x,.35,0],[x+9,.35,0],[x-7,.35,-31],[x-16,.35,-31],gold);
  }

  // Overhead timber trusses and recessed light bands.
  box(0,548,0,1840,18,1740,0x262530);
  for (let i=-4;i<=4;i++) {
    box(i*210,526,0,20,29,1720,walnut);
    box(i*210,510,0,23,4,1720,cedar);
  }
  for (let i=-3;i<=3;i++) {
    box(0,497,i*242,1820,26,30,cedar);
    box(0,484,i*242,1820,6,34,walnut);
    for (const side of [-1,1]) {
      box(side*420,480,i*242,446,6,17,bronze);
      box(side*420,476,i*242,440,3,12,pearl,2.4);
    }
  }
  function lantern(x,z) {
    box(x,459,z,2,59,2,ink);
    turned(x,327,z,[[0,0],[18,0],[18,9],[15,10],[15,91],[18,91],[18,100],[0,100]],ink,16);
    const ribs = [[14,9]];
    for(let i=1;i<=14;i++) {
      const r = 15 + 12*sin(PI*i/14)**.43;
      const h = 9 + i*5.9;
      ribs.push([r,h-1.15,1.06+.44*sin(PI*i/14)],[r-.6,h,.58]);
    }
    turned(x,327,z,ribs,0xff773e,16);
    box(x,317,z,3,20,3,gold);
    box(x,301,z,7,18,7,0xb33522);
  }
  function banner(x,z,red) {
    const fabric = red ? 0xa42821 : 0x162337;
    box(x,463,z,171,6,6,bronze);
    for (let k=0;k<12;k++) {
      const l = x + (k-6)*12, r = l+12;
      const offset = n => z + 4*cos(n*PI/2);
      quad([l,115,offset(k)],[r,115,offset(k+1)],[r,460,offset(k+1)],[l,460,offset(k)],
        fabric, k%4<2 ? .66 : .92, k%4<2 ? 1 : 1.4);
    }
    for (const sign of [-1,1]) panel(x+sign*65,285,z+5,1.5,336,gold);
    for (const y of [131,143,431]) panel(x,y,z+5,128,3,gold);
    crest(x,334,z+6,51,pearl);
    for (const sign of [-1,1]) for (let j=0;j<3;j++) {
      const y=195+20*j;
      const a=[x,y,z+6], b=[x+sign*43,y+18,z+6], c=[x+sign*43,y+26,z+6], d=[x,y+8,z+6];
      if(sign>0) quad(a,b,c,d,gold);
      else quad(b,a,d,c,gold);
    }
  }
  function post(x,z) {
    box(x,243,z,36,486,38,walnut);
    box(x,245,z+20,20,470,4,cedar);
    box(x,30,z,46,60,47,ink);
    for (const y of [60,421,464]) box(x,y,z,48,5,49,bronze);
    box(x,474,z,80,19,54,cedar);
    box(x,485,z,115,10,56,walnut);
  }
  function windowPanel(x,z,w) {
    box(x,257,z,w,300,13,walnut);
    panel(x,256,z+7,w-10,282,0xffd5a2,.53,1.5);
    for (let i=1;i<8;i++) box(x+(i/8-.5)*w,257,z+10,3,290,5,cedar);
    for (let j=1;j<6;j++) box(x,114+j*47,z+10,w,3,6,cedar);
    box(x,257,z+12,10,300,6,walnut);
    box(x,109,z+8,w,10,25,oak);
    box(x,406,z+5,w+18,16,31,walnut);
    box(x,399,z+20,w+8,2,3,bronze);
  }
  function bench(x,z) {
    box(x,42,z,230,10,53,oak);
    box(x,34,z,216,8,36,walnut);
    for(const side of [-1,1]) {
      box(x+side*90,18,z,12,37,42,cedar);
      box(x+side*90,4,z,22,7,50,ink);
      box(x+side*49,51,z,90,8,46,side===1?0x802d25:0x223445);
    }
  }
  function leaderboard() {
    // Local +Z faces into the room. The live 16:9 display occupies x=838,
    // y=166..418 and z=-224..224 in world space, inside the metal frame.
    for (let i=-12;i<=12;i++) box(i*20,269,-884,15,415,16,i%2 ? cedar : walnut);
    box(0,292,-871,471,278,32,ink);
    box(0,292,-850,477,281,12,bronze);
    box(0,292,-844,473,277,7,0x232a32);
    panel(0,292,-840,455,259,gold);
    panel(0,292,-839,452,256,0x141821);
    panel(0,292,-838,448,252,0x02050a);
    panel(211,158,-839,9,2,0x6affd0,1.4);
    panel(0,145,-867,421,15,0xd59449,.07,1.32);
    box(0,152,-855,421,2,8,0xffdb94,1.6);
  }
  // Timber walls, repeating screens and low waiting benches.
  for (const side of [-1,1]) {
    wall(0,side);
    box(0,266,-908,1720,544,20,0x533029);
    box(0,47,-888,1720,94,35,walnut);
    for (const y of [21,88,434,478]) box(0,y,-875,1700,14,28,cedar);
    for (const sign of [-1,1]) {
      for (const x of [side > 0 ? 270 : 155,505,825]) post(x*sign,-873);
      for (const [x,width] of [side > 0 ? [388,201] : [329,319], [669,286]]) {
        windowPanel(x*sign,-884,width);
        bench(x*sign,-831);
      }
      lantern(sign*505,-833);
    }
    if (side > 0) {
      leaderboard();
      continue;
    }
    // Twin recessed doors with a pair of brass pulls.
    for (const sign of [-1,1]) {
      box(71*sign,175,-865,138,350,13,ink);
      for(let i=0;i<6;i++) box((19+21*i)*sign,175,-855,17,326,8,i%2?cedar:0x613225);
      box(21*sign,137,-844,6,54,11,gold);
      box(71*sign,297,-849,127,4,5,bronze);
    }
    box(0,354,-860,291,14,44,walnut);
    box(0,347,-839,266,4,7,pearl,1.9);
    crest(0,394,-856,31,gold);
  }

  wall(-1,0);
  box(0,262,-859,1810,537,20,ink);
  for(const dir of [-1,1]) {
    post(460*dir,-829);
    post(865*dir,-829);
    windowPanel(660*dir,-833,360);
    bench(660*dir,-779);
    lantern(460*dir,-786);
  }
  // Reverse wall mural, framed in shoji, with three ridgelines at dusk.
  panel(0,243,-838,885,425,0xffb570,1.3,.36);
  circle(114,293,-836,92,92,0xffe7a2);
  for (const [layer, shade] of [0x9e5142,0x534150,0x233042].entries()) {
    const ridge = x => 171 - layer*53 + 31*sin(x*.026+layer) + 23*cos(x*.05+layer*2)
      + 126 * max(0, 1-Math.abs(x+93+173*layer)/154);
    const z = -833+layer*3;
    for(let x=-440;x<440;x+=20) {
      quad([x,12,z],[x+20,12,z],[x+20,max(15,ridge(x+20)),z],[x,max(15,ridge(x)),z],shade,.54,1);
    }
  }
  for(const dir of [-1,1]) {
    for(const x of [205,307,406]) box(x*dir,245,-819,8,430,14,walnut);
    banner(307*dir,-810,false);
  }
  for(const y of [19,459]) box(0,y,-821,900,28,25,cedar);

  wall(1,0);
  // Back wall and entry banners.
  box(0,265,-861,1820,550,25,walnut);
  for(let n=-43;n<=43;n++) {
    box(n*20,240,-836,15,480,21,n%3===0?cedar:oak,.68+.12*cos(n*2));
  }
  box(0,463,-811,1800,36,41,walnut);
  box(0,443,-791,1760,4,4,gold,1.55);
  box(0,32,-816,1800,64,45,ink);
  box(0,64,-796,1775,3,8,bronze);
  for (const side of [-1,1]) {
    for (const x of [383,856]) post(x*side,-805);
    banner(491*side,-797,true);
    windowPanel(710*side,-817,256);
    lantern(384*side,-767);
  }
  // Recessed sign enclosure.
  box(0,305,-808,725,263,36,ink);
  panel(0,306,-788,698,239,0x172335,.65,1.38);
  for(const side of [-1,1]) {
    box(side*353,305,-786,4,250,7,bronze);
    box(side*342,305,-784,2,221,6,gold);
  }
  for (const y of [183,428]) box(0,y,-786,710,5,7,bronze);
  for (const y of [194,416]) panel(0,y,-782,686,1.5,gold);
  for (const side of [-1,1]) {
    panel(159*side,292,-782,291,2,bronze);
    panel(307*side,350,-782,4,61,gold);
  }
  quad([-8,292,-782],[0,284,-782],[8,292,-782],[0,300,-782],gold);
  word('JIUQUEST',0,350,-783,540,84,[pearl,gold],.2);
  word('TOURNAMENT REGISTRATION',0,247,-783,593,31,pearl,0,2.3);

  // Cups on lacquer plinths, in front of the illuminated screens.
  function trophy(x, z, scale) {
    const y = 101;
    box(x,89,z,62*scale,23,44,ink);
    panel(x,89,z+22.5,38*scale,10,bronze);
    const profile = [[0,0],[23,0],[22,6],[11,10],[7,28],[11,32],[10,38],[25,50],[32,81],[34,86],[29,86],[26,77],[0,65]];
    turned(x,y,z,profile.map(([r,h]) => [r*scale,h*scale]),gold);
    for(const side of [-1,1]) circle(x+side*29*scale,y+64*scale,z,18*scale,4*scale,gold,24);
  }
  function bamboo(x,z) {
    turned(x,0,z,[[0,0],[18,0],[19,5],[27,44],[28,50],[23,50],[22,46],[0,46]],0x2d4551,16);
    turned(x,0,z,[[26.8,41],[27.6,44]],gold,16);
    for (let stem=-2;stem<=2;stem++) {
      const u=x+stem*8, v=z+9*sin(3+stem*4), height=166-Math.abs(stem)*25;
      turned(u,43,v,[[2,0],[2,height],[0,height]],0x6c8046,8);
      for (let j=0;j<4;j++) {
        const h=34+height-19*j;
        turned(u,h,v,[[2.5,0],[2.5,2]],0x9a9961,8);
        for (let i=0;i<5;i++) {
          const a=i*2.4+j*1.4+stem;
          const dx=32*cos(a), dz=17*sin(a);
          const dy=6+10*sin(2*a);
          const base=[u,h,v], tip=[u+dx,h+dy,v+dz];
          const left=[u+dx*.44+4*sin(a),h+dy*.44-3,v+dz*.44-4*cos(a)];
          const right=[u+dx*.44-4*sin(a),h+dy*.44+6,v+dz*.44+4*cos(a)];
          const shade=i%2 ? 0x447359 : 0x70935d;
          quad(base,left,tip,right,shade,.64,1.08);
          quad(base,right,tip,left,shade,.64,1.08);
        }
      }
    }
  }
  for(const side of [-1,1]) {
    bamboo(side*495,-778);
    box(side*710,38,-787,259,77,69,cedar);
    box(side*710,78,-787,268,6,74,ink);
    panel(side*710,46,-752,225,39,walnut);
    panel(side*710,71,-752,246,3,gold);
    trophy(side*710,-785,1.16);
    for(const dir of [-1,1]) trophy(side*710+dir*80,-785,.68);
  }

  // Registration counter. The opening behind it is reserved for the host.
  box(0,7,-580,486,14,91,ink);
  box(0,15,-580,487,2,92,gold,1.38);
  box(0,57,-580,503,82,104,walnut);
  for (let i=-24; i<=24; i++) {
    box(10*i,57,-526,7,81,5,i%3===0?cedar:oak);
  }
  box(0,99,-580,516,4,115,gold);
  box(0,105.5,-580,520,9,120,ink);
  box(0,57,-524,175,85,8,ink);
  crest(0,57,-519,34,gold);
  for (const dir of [-1,1]) {
    panel(dir*62,57,-519,30,2,bronze);
    box(dir*167,111,-555,105,2,50,0x19232e);
    const x=dir*162;
    // A folded stand with a small, illuminated check-in display.
    box(x,113,-582,36,2,21,ink);
    box(x,124,-582,7,24,6,bronze);
    box(x,139,-581,50,30,4,ink);
    panel(x,139,-578,46,26,0x2f495b,.55,1);
    crest(x-12,139,-577,7.6,gold);
    for (let i=0;i<3;i++) panel(x+9,144-i*5,-577,i===1?20:14,1.5,pearl);
    for(const shift of [-1,1]) {
      box(x+shift*22,113,-548,19,1.3,27,walnut);
      panel(x+shift*22,113,-534,19,.9,bronze);
      box(x+shift*22,114,-548,17,1,24,pearl);
      box(x+shift*22,114.8,-559,8,.8,3,ink);
    }
  }
  turned(60,110,-546,[[0,0],[8,0],[8,1],[7,2],[6,5],[4,7],[1,8],[1,10],[3,10],[3,11],[0,11]],gold,16);

  // Registration laptop. Keep the front of the screen centred on the
  // interaction target at (0, 133.5, -559), above the keyboard.
  box(0,110.5,-540.5,62,1,34,ink);
  box(0,111.95,-540.5,66,1.9,37,0x758397);
  box(0,112.8,-540.5,65.7,.4,36.7,0x8593a3);
  panel(0,112.3,-521.9,16,.6,0x303945);
  panel(27,112.3,-521.9,2,.5,0x7af9d3);
  box(0,113.1,-544.5,57,.2,20,0x323c49);
  for (let row=0;row<5;row++) for (let col=0;col<14;col++) {
    if (row===4 && col>=4 && col<10) continue;
    const enter = row===2 && col===13;
    box((col-6.5)*4,113.4,-552+row*3.8,3.45,.5,3.2,enter ? gold : 0x11181f);
  }
  box(0,113.4,-536.8,23.45,.5,3.2,0x11181f);
  box(0,113.05,-528.75,20,.1,9,0x45515e);
  box(0,113.14,-528.75,19.2,.1,8.2,0x6b798d);
  for (const side of [-1,1]) {
    box(25*side,113.4,-557,12,2,2.5,ink);
    for (let n=0;n<3;n++) box((29.6+n*.9)*side,113.1,-544,.35,.2,17,0x384351);
  }
  const screenStart = positions.length;
  box(0,133.5,-557,66,41,1.7,0x96a4b8);
  panel(0,133.5,-556,65,40,0x070a10);
  panel(0,133.5,-555.9,62,36,0x234066,.35,1.55);
  panel(0,152.5,-555.9,.7,.7,0x828a94);
  crest(0,141,-555.75,8,gold);
  for (const side of [-1,1]) panel(side*20,141,-555.75,15,.38,bronze);
  word('JOIN MATCH',0,125,-555.7,53,8.3,pearl,.1);
  panel(0,118.5,-555.75,53,.52,gold);
  for (let i=screenStart;i<positions.length;i+=3) {
    positions[i+2] -= (positions[i+1]-113)*6/41;
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions,3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors,3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: .86 });
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  return { mesh, dispose() { geometry.dispose(); material.dispose(); } };
}
