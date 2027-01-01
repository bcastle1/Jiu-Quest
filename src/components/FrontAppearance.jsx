import { useEffect, useRef } from 'react';
import { photographedSkinWeight } from '../unreal/athleteSkin.js';
import { portraitSkin, tintFacePixel, tintPortraitSkin } from '../unreal/portraitSkin.js';
import { athleteFace, hasRenderedHair } from '../unreal/athleteHeadOptions.js';
import { frontFacialHair } from '../unreal/frontFacialHair.js';
import { UNREAL_ATHLETE } from '../unreal/athlete.js';
import { ATHLETE_HEADS } from '../unreal/athleteHeads.js';

const { width, height } = UNREAL_ATHLETE;
const masks = '/assets/unreal-athlete/front-skin';
const prepared = new Map();

async function image(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

function protectionMask(face, picture) {
  if (face.front) return picture.key === face.id ? 'native' : 'shaved';
  const cut = picture.key?.split('/')[1] ?? face.base.hair;
  return hasRenderedHair(cut) ? cut : 'shaved';
}

async function render(base, head, facial, mask, transform, bodyTransform) {
  const [body, headPatch, facialPatch, coverage, skinPatch] = await Promise.all([
    image(base), head && image(head), facial && image(facial.url), mask && image(mask),
    mask && facial?.skinUrl && image(facial.skinUrl),
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(body, 0, 0);
  if (headPatch) {
    const [x, y] = ATHLETE_HEADS.athlete.headBox;
    ctx.drawImage(headPatch, x, y);
  }
  if (facialPatch) ctx.drawImage(facialPatch, ...facial.box);
  if (coverage) {
    const head = ctx.getImageData(230, 0, 400, 400);
    ctx.drawImage(coverage, 230, 0);
    const matte = ctx.getImageData(230, 0, 400, 400).data;
    // A shave can reveal skin below the original beard silhouette. Use the
    // replacement photo's alpha and pigmentation there, including new strands.
    let replacement;
    let replacementSkin;
    if (facialPatch) {
      ctx.clearRect(230, 0, 400, 400);
      ctx.drawImage(facialPatch, ...facial.box);
      replacement = ctx.getImageData(230, 0, 400, 400).data;
      if (skinPatch) {
        ctx.drawImage(skinPatch, ...facial.box);
        replacementSkin = ctx.getImageData(230, 0, 400, 400).data;
      }
    }
    for (let i = 0; i < head.data.length; i += 4) {
      let weight = matte[i] / 255;
      if (replacement && replacement[i + 3]) {
        const alpha = replacement[i + 3] / 255;
        const skin = replacementSkin ? replacementSkin[i] / 255 :
          photographedSkinWeight(replacement[i], replacement[i + 1], replacement[i + 2]);
        weight += (skin - weight) * alpha;
      }
      if (!weight) continue;
      tintFacePixel(head.data, i, transform, weight);
    }
    ctx.putImageData(head, 230, 0);
    const exposed = ctx.getImageData(0, 400, width, height - 400);
    tintPortraitSkin(exposed.data, bodyTransform);
    ctx.putImageData(exposed, 0, 400);
  }
  return canvas;
}

// The profile mesh can sample the same portrait even when there is no
// tint or beard overlay and the still only needs its native image layers.
export function frontArtwork(fighter, picture) {
  const transform = portraitSkin(fighter);
  const facial = frontFacialHair(fighter);
  const face = athleteFace(fighter.athleteFace);
  const mask = transform && `${masks}/${face.id}-${protectionMask(face, picture)}.webp`;
  const head = picture.head?.url;
  const base = picture.base;
  const facialUrl = facial?.url;
  const key = JSON.stringify([base, head, mask, fighter.athleteSkinTone, facialUrl]);
  function load() {
    if (!prepared.has(key)) {
      if (prepared.size >= 4) prepared.delete(prepared.keys().next().value);
      const build = render(base, head, facial, mask, transform, portraitSkin(fighter, true)).catch(error => {
        if (prepared.get(key) === build) prepared.delete(key);
        throw error;
      });
      prepared.set(key, build);
    }
    return prepared.get(key);
  }
  return { key, overlay: Boolean(mask || facialUrl), load };
}

export default function FrontAppearance({ fighter, picture }) {
  const ref = useRef(null);
  const { key, overlay, load } = frontArtwork(fighter, picture);
  useEffect(() => {
    if (!overlay) return;
    let active = true;
    load().then(source => {
      if (!active || !ref.current) return;
      ref.current.getContext('2d').drawImage(source, 0, 0);
      ref.current.dataset.ready = 'true';
    }).catch(() => { /* The native layers remain visible when an optional asset fails. */ });
    return () => { active = false; };
  }, [key]);
  if (!overlay) return null;
  return <canvas key={key} className="athlete-front-appearance" ref={ref} width={width} height={height} aria-hidden="true" />;
}
