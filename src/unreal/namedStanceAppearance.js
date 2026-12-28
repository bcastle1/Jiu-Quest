import { drawStandingNeck, greetingNape } from './standingNeck.js';
import { classicStandingGroom, standingSourceFighter } from './classicStanceLook.js';
import { hasFeminineBody } from './athleteBody.js';
import { drawStandingHandContact, fitStandingRole, standingFitRegions } from './standingBodyFit.js';
import { eraseStandingBeard, standingBeardErase, standingGroomCut, standingHeadCut } from './standingAnimationAppearance.js';
import { standingCutImage } from './standingCrown.js';

// A chosen standing pair can supply several registered poses in one loop.
// Cache the cropped photographed head and its own groom once per neutral view.
const preparedHeads = new WeakMap();

export function bareStandingFighter(fighter) {
  return fighter?.look === 'unreal'
    ? { ...fighter, athleteHair: 'shaved', athleteHairStyled: true }
    : { ...fighter, hairStyle: 'bald' };
}

async function prepareHead(neutral, camera, role, fighter, { makeCanvas, loadImage }) {
  const cuts = await standingHeadCut(camera, role, standingSourceFighter(fighter));
  const classic = await classicStandingGroom(camera, role, fighter);
  const hair = classic ? [] : await standingGroomCut(camera, role, fighter);
  const boxes = [...cuts, ...hair].map(part => part.box);
  if (classic) boxes.push(classic.box);
  if (!boxes.length) throw new Error('The standing head has no registered camera mask.');
  const x = Math.max(0, Math.min(...boxes.map(box => box[0])));
  const y = Math.max(0, Math.min(...boxes.map(box => box[1])));
  const right = Math.min(neutral.width, Math.max(...boxes.map(box => box[0]+box[2])));
  const bottom = Math.min(neutral.height, Math.max(...boxes.map(box => box[1]+box[3])));
  const makePatch = () => makeCanvas(right-x, bottom-y);
  async function drawParts(context, parts) {
    const images = await Promise.all(parts.map(part => standingCutImage(neutral, part.url, loadImage)));
    for (const [i, part] of parts.entries()) {
      const [left,top,w,h] = part.box;
      context.drawImage(images[i], left-x, top-y, w, h);
    }
  }
  const picture = makePatch();
  const mask = picture.getContext('2d', {willReadFrequently:true});
  await drawParts(mask, cuts);
  if (classic) mask.drawImage(classic.image, classic.box[0]-x, classic.box[1]-y);
  const shaved = standingBeardErase(camera, role, fighter);
  if (shaved) await eraseStandingBeard(mask, shaved, hair, { makeCanvas, loadImage }, x, y);
  mask.globalCompositeOperation = 'source-in';
  mask.drawImage(neutral, -x, -y);
  let groom = null;
  if (classic || hair.length) {
    groom = makePatch();
    const alpha = groom.getContext('2d', {willReadFrequently:true});
    if (classic) alpha.drawImage(classic.image, classic.box[0]-x, classic.box[1]-y);
    else await drawParts(alpha, hair);
  }
  return { picture, groom, baseCut: cuts[0]?.url, x, y };
}

function chosenHead(neutral, camera, role, fighter, helpers) {
  if (!preparedHeads.has(neutral)) preparedHeads.set(neutral, new Map());
  const heads = preparedHeads.get(neutral);
  const key = camera+'-'+role;
  if (!heads.has(key)) {
    const pending = prepareHead(neutral, camera, role, fighter, helpers);
    heads.set(key, pending);
    pending.catch(() => { if (heads.get(key) === pending) heads.delete(key); });
  }
  return heads.get(key);
}

// The mask bounds and the six-point affine share neutral camera coordinates.
async function transferHead(ctx, actor, helpers, castRoles, shot) {
  const { makeCanvas, loadImage } = helpers;
  const slot = actor.head;
  const source = await chosenHead(await actor.neutral, actor.camera, actor.sourceRole, actor.fighter, helpers);
  // Transform the photographed head corners into the named pose. Only this
  // rectangle can receive these hair, skin and foreground-occlusion pixels.
  const [a,b,c,d,e,f] = slot.affine;
  const x1 = source.x + source.picture.width, y1 = source.y + source.picture.height;
  const corners = [[source.x,source.y],[x1,source.y],[source.x,y1],[x1,y1]];
  const xs = corners.map(([x,y]) => a*x+c*y+e);
  const ys = corners.map(([x,y]) => b*x+d*y+f);
  const margin = 2;
  const left = Math.max(0,Math.floor(Math.min(...xs))-margin);
  const top = Math.max(0,Math.floor(Math.min(...ys))-margin);
  const right = Math.min(ctx.canvas.width,Math.ceil(Math.max(...xs))+margin);
  const bottom = Math.min(ctx.canvas.height,Math.ceil(Math.max(...ys))+margin);
  if (right <= left || bottom <= top) return;
  const transform = [a,b,c,d,e-left,f-top];
  const target = makeCanvas(right-left, bottom-top);
  const paint = target.getContext('2d', {willReadFrequently:true});
  paint.setTransform(...transform);
  paint.drawImage(source.picture, source.x, source.y);
  paint.resetTransform();
  let visibleNapeHair;
  if (slot.neck) {
    const fallback = sampleSkin(await actor.skinNeutral,slot.skin.sample);
    const nape = greetingNape(shot,actor);
    const getBareHead = nape && source.groom ? async () => {
      const neutral = await helpers.neutralFrame(actor.camera,actor.sourceRole !== actor.role,'bare');
      return chosenHead(neutral,actor.camera,actor.sourceRole,bareStandingFighter(actor.fighter),helpers);
    } : null;
    visibleNapeHair = await drawStandingNeck(ctx,target,source,slot,left,top,helpers,fallback,nape,getBareHead);
  }
  if (slot.foreground) {
    const barrier = makeCanvas(target.width, target.height);
    const foreground = barrier.getContext('2d', {willReadFrequently:true});
    async function drawPlate(context, plate, fit) {
      const registered = (fit && plate.fitted) || plate;
      const [x,y,w,h] = registered.box;
      context.drawImage(await loadImage(registered.url), x-left,y-top,w,h);
    }
    for (const actor of castRoles) {
      const part = slot.foreground[actor.role];
      if (part) await drawPlate(foreground, part, actor.fit);
    }
    if (slot.collar && source.groom) {
      // A photographed long lock lies over its wearer's lapel. Gesturing
      // fingers and sleeves in front of the head still occlude the lock.
      const atCollar = makeCanvas(target.width, target.height);
      const overlay = atCollar.getContext('2d', {willReadFrequently:true});
      overlay.setTransform(...transform);
      overlay.drawImage(source.groom, source.x, source.y);
      overlay.resetTransform();
      overlay.globalCompositeOperation = 'destination-in';
      const collar = makeCanvas(target.width, target.height);
      await drawPlate(collar.getContext('2d', {willReadFrequently:true}), slot.collar, actor.fit);
      overlay.drawImage(collar, 0, 0);
      foreground.globalCompositeOperation = 'destination-out';
      foreground.drawImage(atCollar, 0, 0);
    }
    if (visibleNapeHair) {
      const [x,y]=slot.neck.box;
      foreground.globalCompositeOperation='destination-out';
      foreground.drawImage(visibleNapeHair,x-left,y-top);
    }
    paint.globalCompositeOperation = 'destination-out';
    paint.drawImage(barrier, 0, 0);
  }
  ctx.drawImage(target, left, top);
}

const skinSamples = new WeakMap();

function sampleSkin(neutral, points) {
  if (!skinSamples.has(neutral)) skinSamples.set(neutral, new Map());
  const samples = skinSamples.get(neutral);
  const key = JSON.stringify(points);
  if (samples.has(key)) return samples.get(key);
  const ctx = neutral.getContext('2d', { willReadFrequently: true });
  const sums = [0,0,0];
  for (const [x,y] of points) {
    const data = ctx.getImageData(x-1,y-1,3,3).data;
    for (let i=0; i<data.length; i+=4) {
      for (let ch=0; ch<3; ch++) sums[ch] += data[i+ch];
    }
  }
  const color = sums.map(sum => sum/(points.length*9));
  samples.set(key,color);
  return color;
}

async function tintSkin(ctx, neutral, skin, loadImage) {
  const current = sampleSkin(neutral, skin.sample);
  const ratio = skin.reference.map((component, i) => Math.min(2.8, Math.max(.25,current[i]/Math.max(1,component))));
  const [left,top,w,h] = skin.box;
  const patch = document.createElement('canvas');
  patch.width=w; patch.height=h;
  const mask = patch.getContext('2d', { willReadFrequently: true });
  mask.drawImage(await loadImage(skin.url),0,0,w,h);
  const coverage = mask.getImageData(0,0,w,h).data;
  const image = ctx.getImageData(left,top,w,h);
  for (let i=0; i<coverage.length; i+=4) {
    const amount=coverage[i+3]/255;
    if (!amount) continue;
    for (let ch=0; ch<3; ch++) image.data[i+ch] *= 1+(ratio[ch]-1)*amount;
  }
  ctx.putImageData(image,left,top);
}

// Some published clips include a small upper-body posture edit after the
// native render. Apply its registered frame-zero map to the fully dressed
// pose once. The running animation can then use the actual movie's motion.
export async function applyPresentation(surface, correction, { makeCanvas, loadImage }) {
  if (!correction) return surface;
  const map = await loadImage(correction.grid);
  const tile = correction.tile ?? [0, 0, map.width, map.height];
  const [, , mapWidth, mapHeight] = tile;
  const mapCanvas = makeCanvas(mapWidth, mapHeight);
  const reader = mapCanvas.getContext('2d', { willReadFrequently: true });
  reader.drawImage(map, ...tile, 0, 0, mapWidth, mapHeight);
  const field = reader.getImageData(0, 0, mapWidth, mapHeight).data;
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  const { width, height } = surface;
  const [left, top, right, bottom] = correction.bounds;
  // The bow has many pose changes. Read only the fitted area and the
  // neighboring pixels that the displacement field can sample.
  const pad = Math.ceil(128 * correction.scale) + 1;
  const x0 = Math.max(0, left - pad), y0 = Math.max(0, top - pad);
  const stride = Math.min(width, right + pad) - x0;
  const rows = Math.min(height, bottom + pad) - y0;
  const original = ctx.getImageData(x0, y0, stride, rows);
  const result = new ImageData(new Uint8ClampedArray(original.data), stride, rows);
  const pixel = (x, y) => ((y - y0) * stride + x - x0) * 4;
  function address(value, limit) {
    return Math.max(0, Math.min(limit - 1, value));
  }
  const xScale = (mapWidth - 1) / width, yScale = (mapHeight - 1) / height;
  for (let y = top; y < bottom; y++) {
    const gy = (y + .5) * yScale, iy = Math.floor(gy), ay = gy - iy;
    for (let x = left; x < right; x++) {
      const gx = (x + .5) * xScale, ix = Math.floor(gx), ax = gx - ix;
      const offset = (iy * mapWidth + ix) * 4;
      const below = offset + mapWidth * 4;
      const fieldAt = ch => ((field[offset + ch] * (1 - ax) + field[offset + 4 + ch] * ax) * (1 - ay)
        + (field[below + ch] * (1 - ax) + field[below + 4 + ch] * ax) * ay - 128) * correction.scale;
      const dx = fieldAt(0), dy = fieldAt(1);
      if (Math.abs(dx) + Math.abs(dy) < .01) continue;
      const px = address(x + dx, width), py = address(y + dy, height);
      const fx = Math.floor(px), fy = Math.floor(py);
      const nx = address(fx + 1, width), ny = address(fy + 1, height);
      const rx = px - fx, ry = py - fy;
      const upperLeft = pixel(fx, fy), upperRight = pixel(nx, fy);
      const lowerLeft = pixel(fx, ny), lowerRight = pixel(nx, ny);
      const target = pixel(x, y);
      for (let ch = 0; ch < 4; ch++) {
        result.data[target + ch] = (original.data[upperLeft + ch] * (1-rx) + original.data[upperRight + ch] * rx) * (1-ry)
          + (original.data[lowerLeft + ch] * (1-rx) + original.data[lowerRight + ch] * rx) * ry;
      }
    }
  }
  ctx.putImageData(result, x0, y0, left - x0, top - y0, right - left, bottom - top);
  return surface;
}


export function prepareNamedStance(shot, cast, {loadImage,neutralFrame}) {
  const {wardrobe} = shot;
  const selectedRoles = shot.singleRole ? [shot.singleRole] : wardrobe.backToFront;
  const roles = selectedRoles.map(role => {
    const fighter = role === 'lead' ? cast.fighter : cast.opponent;
    const fit = fighter?.look === 'unreal' && hasFeminineBody(fighter.athleteFace) ? wardrobe.bodyFits?.[role] : null;
    const head = wardrobe.headSlots[role];
    const sourceRole = head.role ?? role;
    const camera = head.camera ?? shot.camera;
    const reversed = sourceRole !== role;
    const neutral = neutralFrame(camera, reversed);
    const skinNeutral = fit?.hands?.length ? neutralFrame(camera, reversed, 'native-skin') : neutral;
    return { role, fighter, fit, head, camera, sourceRole, neutral, skinNeutral };
  });
  // These registered photographs are independent. Decode one selected pose
  // together, so its collar, sleeves and exposed skin can paint without a
  // network or decoder round trip between successive canvas operations.
  const garments = wardrobe.garmentAtlas ? [wardrobe.garmentAtlas.url] : Object.values(wardrobe.layers);
  const inputs = [wardrobe.base, ...garments, wardrobe.subjectMatte];
  if (shot.singleRole || roles.some(actor => actor.fit)) {
    if (!shot.singleRole && !wardrobe.subjectMatte) inputs.push(wardrobe.bodyBackdrop);
    for (const actor of roles) inputs.push(wardrobe.bodyRoles[actor.role].url);
  }
  for (const { head, fit, camera, sourceRole, fighter } of roles) {
    inputs.push(head.skin?.url);
    const hasHair = fighter?.look === 'unreal' ? standingGroomCut(camera,sourceRole,fighter).length : fighter?.hairStyle !== 'bald';
    if (head.collar && hasHair) inputs.push(((fit && head.collar.fitted) || head.collar).url);
    for (const actor of roles) {
      const part = head.foreground?.[actor.role];
      if (part) inputs.push(((actor.fit && part.fitted) || part).url);
    }
  }
  const photos = Promise.all([...inputs.filter(Boolean).map(loadImage), ...roles.flatMap(actor => [actor.neutral, actor.skinNeutral])]);
  return { roles, photos };
}

export async function composeNamedStance(shot, cast, helpers, prepared) {
  const { makeCanvas, loadImage, tintGarments } = helpers;
  const { wardrobe } = shot;
  const { roles, photos } = prepared ?? prepareNamedStance(shot,cast,helpers);
  const [base] = await photos;
  const surface = makeCanvas(shot.width,shot.height);
  const ctx = surface.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(base,0,0,shot.width,shot.height);
  await tintGarments(ctx,{width:shot.width,height:shot.height,layers:wardrobe.layers},wardrobe,cast);
  for (const { head, skinNeutral } of roles) {
    if (head.skin) await tintSkin(ctx,await skinNeutral,head.skin,loadImage);
  }
  let bodies;
  if (shot.singleRole || roles.some(actor => actor.fit)) {
    bodies = makeCanvas(shot.width, shot.height);
    const stage = bodies.getContext('2d', {willReadFrequently:true});
    if (!shot.singleRole && !wardrobe.subjectMatte) stage.drawImage(await loadImage(wardrobe.bodyBackdrop), 0, 0);
    const isolated = new Map();
    for (const {role} of roles) {
      const single=makeCanvas(shot.width,shot.height);
      const person=single.getContext('2d', {willReadFrequently:true});
      const mask=wardrobe.bodyRoles[role];
      person.drawImage(await loadImage(mask.url),...mask.box);
      if (shot.singleRole) isolateStandingBody(person, mask.box);
      person.globalCompositeOperation='source-in';
      person.drawImage(surface,0,0);
      isolated.set(role,single);
    }
    for (const {role,fit} of roles) {
      const opponent=role==='lead'?'other':'lead';
      if (isolated.has(opponent)) drawStandingHandContact(stage,fit?.hands,isolated.get(role),isolated.get(opponent));
    }
    for (const {role,fit} of roles) {
      stage.drawImage(fitStandingRole(isolated.get(role),fit),0,0);
    }
  }
  if (wardrobe.subjectMatte) {
    ctx.globalCompositeOperation='destination-in';
    ctx.drawImage(await loadImage(wardrobe.subjectMatte),0,0,shot.width,shot.height);
    ctx.globalCompositeOperation='source-over';
  }
  if (shot.singleRole) {
    ctx.clearRect(0, 0, surface.width, surface.height);
    ctx.drawImage(bodies, 0, 0);
  } else if (bodies) {
    // The original floor pixels include contact shadows at both soles.
    // Fitted torso and hand silhouettes can expose the background.
    for (const {fit} of roles) {
      if (!fit) continue;
      for (const box of standingFitRegions(fit)) {
        ctx.clearRect(...box);
        ctx.drawImage(bodies,...box,...box);
      }
    }
  }
  for (const actor of roles) await transferHead(ctx, actor, helpers, roles, shot);
  await helpers.fitShoulders(surface, shot);
  return applyPresentation(surface, wardrobe.presentation, helpers);
}

// The native ownership passes partition the two visible bodies, including
// antialiased edges. On their own, a few detached edge pixels from the other
// athlete can look like floating fingers. Keep the connected body and its
// original antialiased boundary when playing one athlete from a paired take.
function isolateStandingBody(context, box) {
  const pixels = context.getImageData(...box);
  const { data, width, height } = pixels;
  const stride = width + 2;
  const labels = new Int32Array(stride * (height + 2));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 80) labels[(y + 1) * stride + x + 1] = -1;
    }
  }
  const queue = new Int32Array(width * height);
  const neighbors = [-stride - 1, -stride, -stride + 1, -1, 1, stride - 1, stride, stride + 1];
  let label = 0, largest = 0, largestSize = 0;
  for (let p = stride; p < labels.length - stride; p++) {
    if (labels[p] !== -1) continue;
    labels[p] = ++label;
    queue[0] = p;
    let end = 1;
    for (let i = 0; i < end; i++) {
      for (const offset of neighbors) {
        const next = queue[i] + offset;
        if (labels[next] !== -1) continue;
        labels[next] = label;
        queue[end++] = next;
      }
    }
    if (end > largestSize) { largest = label; largestSize = end; }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = (y * width + x) * 4 + 3;
      if (!data[alpha]) continue;
      const p = (y + 1) * stride + x + 1;
      if (labels[p] !== largest && !neighbors.some(offset => labels[p + offset] === largest)) data[alpha] = 0;
    }
  }
  context.putImageData(pixels, box[0], box[1]);
}
