import { beltColors } from '../data/curriculum.js';
import { unrealPositionTints } from './positionStills.js';
import { standingBeltTint } from './standingBeltTint.js';
import { paintAtlasBeltPanels } from './atlasBeltPanels.js';
import { standingMediaUrl } from './standingMedia.js';
import { eraseStandingBeard, standingAnimationAppearance, standingBeardErase, standingGroomCut, standingHeadCut } from './standingAnimationAppearance.js';
import { portraitSkin, tintPortraitSkin } from './portraitSkin.js';
import { needsStandingFacialHair, standingFacialHair } from './standingFacialHair.js';
import { applyClassicStanceLook, classicStandingHeadMask, standingExposedBody, standingSourceFighter } from './classicStanceLook.js';
import { applyPresentation, bareStandingFighter, composeNamedStance, prepareNamedStance } from './namedStanceAppearance.js';
import { referenceNeckFit, standingShoulderFit } from './standingPoseFit.js';
import { hasFeminineBody } from './athleteBody.js';
import { fitStandingRole } from './standingBodyFit.js';
import { registerStandingCrown, standingCutImage } from './standingCrown.js';


export function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export async function loadStanceImage(url) {
  if (!url) throw new Error('Missing stance image');
  const image = new Image();
  image.src = standingMediaUrl(url);
  await image.decode();
  return image;
}

const selectedBelt = (fighter, rank) => beltColors[rank?.belt ?? fighter?.belt] ?? beltColors.white;

async function drawOverlays(context, overlays, loadImage) {
  const images = await Promise.all(overlays.map(part => loadImage(part.url)));
  overlays.forEach(({ style }, i) => {
    const px = (value, size) => parseFloat(value) * size / 100;
    const { width, height } = context.canvas;
    context.drawImage(images[i], px(style.left, width), px(style.top, height), px(style.width, width), px(style.height, height));
  });
}

async function drawGarments(context, still, picture, cast, loadImage) {
  const tints = unrealPositionTints(still, {
    lead: cast.fighter, other: cast.opponent,
    leadBeltColor: selectedBelt(cast.fighter, cast.fighterBelt),
    otherBeltColor: selectedBelt(cast.opponent, cast.opponentBelt),
  });
  if (picture.garmentAtlas) {
    const atlas = picture.garmentAtlas;
    const image = await loadImage(atlas.url);
    const fabric = makeCanvas(image.width,image.height);
    const paint = fabric.getContext('2d', {willReadFrequently:true});
    for (const {name,color} of tints) {
      paint.fillStyle = color;
      for (const [sx,sy,,,w,h] of atlas.parts[name]) paint.fillRect(sx,sy,w,h);
    }
    // Tint before multiplying so the original light pass masks the panel
    // and stripes as well as the colored cloth, including occluded tails.
    paintAtlasBeltPanels(paint, atlas, cast);
    paint.globalCompositeOperation = 'multiply';
    paint.drawImage(image,0,0);
    context.save();
    context.globalCompositeOperation = 'lighter';
    for (const {name} of tints) {
      for (const [sx,sy,x,y,w,h] of atlas.parts[name]) {
        context.drawImage(fabric,sx,sy,w,h,x,y,w,h);
      }
    }
    context.restore();
    return;
  }
  const lights = await Promise.all(tints.map(tint => loadImage(picture.layers?.[tint.name] ?? tint.url)));
  const fabric = makeCanvas(still.width, still.height);
  const color = fabric.getContext('2d', {willReadFrequently:true});
  context.save();
  context.globalCompositeOperation = 'lighter';
  for (const [index, tint] of tints.entries()) {
    color.globalCompositeOperation = 'copy';
    color.drawImage(lights[index], 0, 0, fabric.width, fabric.height);
    color.globalCompositeOperation = 'multiply';
    const belt = standingBeltTint(tint, cast.fighterBelt?.stripes ?? cast.fighter?.stripes,
      cast.opponentBelt?.stripes ?? cast.opponent?.stripes);
    if (belt) color.drawImage(await loadImage(belt), 0, 0, fabric.width, fabric.height);
    else {
      color.fillStyle = tint.color;
      color.fillRect(0, 0, fabric.width, fabric.height);
    }
    context.drawImage(fabric, 0, 0);
  }
  context.restore();
}

// The neutral pose supplies the photographed head and skin samples for the
// named stances. Paint the black-gi photo before adding colored fabric.
async function drawSelectedSkinAndBeard(context, appearance, camera, role, fighter, loadImage) {
  if (fighter?.look !== 'unreal') return;
  const beard = needsStandingFacialHair(fighter) && standingFacialHair(fighter, camera, role);
  const transform = portraitSkin(fighter);
  if (!beard && !transform) return;

  // Native hair is already in the photograph. A transferred hairstyle is a
  // separate layer above the jacket and needs no cut in these patches.
  const transferredHair = appearance.picture.hairs.some(part => part.role === role);
  const grooms = transferredHair ? [] : await Promise.all(standingGroomCut(camera, role, fighter).map(async cut => ({
    image: await loadImage(cut.url), box: cut.box,
  })));
  function excludeGroom(paint, left, top) {
    paint.globalCompositeOperation = 'destination-out';
    for (const { image, box: [x,y,w,h] } of grooms) paint.drawImage(image, x-left, y-top, w, h);
  }
  if (beard) {
    const [x,y,w,h] = beard.box;
    const patch = makeCanvas(w,h).getContext('2d');
    patch.drawImage(await loadImage(beard.url), 0, 0);
    excludeGroom(patch, x, y);
    context.drawImage(patch.canvas, x, y);
  }
  if (!transform) return;
  // The studio floor also has warm hues. Use the native exposed-skin, head
  // and ownership mattes to keep each tone on its own fighter.
  const body = await standingExposedBody(camera, role);
  const owner = await loadImage(appearance.otherMask);
  function tint(image, [x,y,w,h], grade, scalpRows = 0) {
    const region = makeCanvas(w,h).getContext('2d', { willReadFrequently: true });
    region.drawImage(image, 0, 0, w, h);
    region.globalCompositeOperation = role === 'lead' ? 'destination-out' : 'destination-in';
    region.drawImage(owner, -x, -y);
    excludeGroom(region, x, y);
    region.globalCompositeOperation = 'source-in';
    region.drawImage(context.canvas, -x, -y);
    const photo = region.getImageData(0, 0, w, h);
    tintPortraitSkin(photo.data, grade, scalpRows * w);
    region.putImageData(photo, 0, 0);
    return [region.canvas, x, y];
  }
  // Both regions sample the original photograph, including at the throat.
  // Named poses read the wrists here to match their hands and feet.
  const [head] = standingHeadCut(camera, role, fighter);
  const bare = fighter.athleteHair === 'shaved' && !transferredHair && !grooms.length;
  // The highest brow in either camera is 54 pixels below the shaved cut.
  const face = tint(await loadImage(head.url), head.box, transform, bare ? 52 : 0);
  context.drawImage(...tint(body.canvas, body.box, portraitSkin(fighter, true)));
  context.drawImage(...face);
}

export async function drawNeutral(camera, cast, loadImage = loadStanceImage) {
  const appearance = standingAnimationAppearance(camera, standingSourceFighter(cast.fighter), standingSourceFighter(cast.opponent));
  if (!appearance) throw new Error('Missing standing camera artwork');
  const { still, picture } = appearance;
  const surface = makeCanvas(still.width, still.height);
  const context = surface.getContext('2d', { willReadFrequently: true });
  const base = await loadImage(picture.base);
  context.drawImage(base, 0, 0, still.width, still.height);
  if (picture.otherBase) {
    const other = await loadImage(picture.otherBase);
    context.save();
    // Camera-specific registration can mask the near fighter in an overlapping view.
    if (picture.otherMask) {
      const layer = makeCanvas(still.width, still.height);
      const ctx = layer.getContext('2d');
      ctx.drawImage(other, 0, 0, still.width, still.height);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(await loadImage(picture.otherMask), 0, 0, still.width, still.height);
      context.drawImage(layer, 0, 0);
    } else {
      context.beginPath();
      context.rect(still.width / 2, 0, still.width / 2, still.height);
      context.clip();
      context.drawImage(other, 0, 0, still.width, still.height);
    }
    context.restore();
  }
  await drawOverlays(context, picture.heads, loadImage);
  const roles = [['lead', cast.fighter], ['other', cast.opponent]];
  for (const [role, fighter] of roles) {
    await drawSelectedSkinAndBeard(context, appearance, camera, role, fighter, loadImage);
  }
  await drawGarments(context, still, picture, cast, loadImage);
  await drawOverlays(context, picture.hairs, loadImage);
  for (const [role, fighter] of roles) {
    if (fighter?.look !== 'unreal') await applyClassicStanceLook(surface, { camera, role, fighter, loadImage });
    else await registerStandingCrown(surface, camera, role, fighter, { makeCanvas, loadImage });
  }
  return surface;
}

// Raw garment passes are only needed while composing one pose.
function poseImages() {
  const images = new Map();
  return url => {
    if (!images.has(url)) images.set(url, loadStanceImage(url));
    return images.get(url);
  };
}

export function createStanceWardrobe(cast) {
  // Fit the assembled jacket once per pose before either motion sampler
  // runs. Keep the original neutral pixels for skin and face registration.
  const shoulderImages = poseImages();
  const fitShoulders = (surface, shot) => applyPresentation(surface, standingShoulderFit(shot),
    { makeCanvas, loadImage: shoulderImages });
  const neutral = new Map();
  const neutralFrame = (camera, swapRoles = false, appearance = 'dressed') => {
    const key = camera + (swapRoles ? '-reversed-' : '-') + appearance;
    if (!neutral.has(key)) {
      let actors = swapRoles ? {
        fighter: cast.opponent, opponent: cast.fighter,
        fighterBelt: cast.opponentBelt, opponentBelt: cast.fighterBelt,
      } : cast;
      // The same clean view can supply both roles when their hair covers a nape.
      if (appearance === 'bare') actors = { ...actors,
        fighter: bareStandingFighter(actors.fighter), opponent: bareStandingFighter(actors.opponent) };
      const images = poseImages();
      // Native skin sample coordinates are registered to the unscaled fingers.
      const source = appearance === 'native-skin' ? url => images(url.replace('/feminine/', '/')) : images;
      const drawing = drawNeutral(camera, actors, source);
      neutral.set(key, drawing);
      drawing.catch(() => { if (neutral.get(key) === drawing) neutral.delete(key); });
    }
    return neutral.get(key);
  };
  const prefetched = new WeakMap();
  const compose = async shot => {
    const previous = shot.wardrobe && prefetched.get(shot.wardrobe);
    const loadImage = previous?.loadImage ?? poseImages();
    if (shot.wardrobe) {
      prefetched.delete(shot.wardrobe);
      return composeNamedStance(shot, cast, {
        neutralFrame, loadImage, makeCanvas, fitShoulders,
        tintGarments: (ctx, still, picture, actors) => drawGarments(ctx, still, picture, actors, loadImage),
      }, previous?.prepared);
    }
    const studio = await neutralFrame(shot.camera);
    const surface = makeCanvas(studio.width, studio.height);
    const ctx = surface.getContext('2d');
    for (const [role, fighter] of [['lead', cast.fighter], ['other', cast.opponent]]) {
      const body = await loadImage('/assets/stance-motion/room/' + shot.camera + '-' + role + '-body.webp');
      const fit = fighter?.look === 'unreal' && hasFeminineBody(fighter.athleteFace) ? shot.bodyFits?.[role] : null;
      ctx.drawImage(fitStandingRole(body, fit), 0, 0, surface.width, surface.height);
      const cut = standingHeadCut(shot.camera, role, fighter);
      const shaved = standingBeardErase(shot.camera, role, fighter);
      const head = shaved ? makeCanvas(studio.width, studio.height).getContext('2d') : ctx;
      for (const part of cut) head.drawImage(await standingCutImage(studio, part.url, loadImage), ...part.box);
      if (shaved) {
        await eraseStandingBeard(head, shaved, standingGroomCut(shot.camera, role, fighter), { loadImage, makeCanvas });
        ctx.drawImage(head.canvas, 0, 0);
      }
      const classic = await classicStandingHeadMask(shot.camera, role, fighter);
      if (classic) ctx.drawImage(classic, 0, 0);
    }
    ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(studio, 0, 0);
    await fitShoulders(surface, shot);
    // The greeting's motion field eases the reference fit into the moving bow.
    return shot.camera === 'side' && shot.moveId === 'standing_stance'
      ? applyPresentation(surface, referenceNeckFit, { makeCanvas, loadImage }) : surface;
  };
  // The following pose can decode while the current one paints. Reuse the
  // same promises for composition. A future failure belongs to its own pose.
  compose.preload = shot => {
    if (!shot.wardrobe || prefetched.has(shot.wardrobe)) return;
    const loadImage = poseImages();
    // A future input can fail synchronously during registration. Report it
    // when playback reaches that pose, preserving the preceding gesture.
    try {
      const prepared = prepareNamedStance(shot,cast,{loadImage,neutralFrame});
      prepared.photos.catch(() => {});
      prefetched.set(shot.wardrobe,{loadImage,prepared});
    } catch { /* Composition retries the registration on its own turn. */ }
  };
  return compose;
}
