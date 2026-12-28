import { useEffect, useId, useState } from 'react';
import StandingIdleFilter from './StandingIdleFilter.jsx';
import { beltColors } from '../data/curriculum.js';
import { standingMediaUrl } from '../unreal/standingMedia.js';
import { fittedStandingEyes, fittedStandingJackets, fittedStandingKit, fittedStandingSprite } from '../unreal/standingPoseFit.js';
import { standingHeadPictures } from '../unreal/athleteHeads.js';
import { unrealPositionTints } from '../unreal/positionStills.js';
import { standingBeltTint } from '../unreal/standingBeltTint.js';
import './UnrealPositionStill.css';

// The files one picture of a still needs: the base for the faces of the two
// athletes, their head and hair overlays, and their gi layers. A customized
// face has its own jacket layer fitted at the collar.
function filesOf(still, heads) {
  const layers = Object.entries(still.layers).filter(([name]) => name !== 'base').map(([name, url]) => heads.layers[name] ?? url);
  const eyes = fittedStandingEyes(still, heads.heads);
  const overlays = [...heads.heads, ...heads.hairs, ...eyes].map((part) => part.url);
  const fit = fittedStandingJackets(still, heads.layers);
  return [heads.base, heads.otherBase, ...overlays, ...layers, ...fit.flatMap(patch => [patch.url, patch.waistUrl])].filter(Boolean);
}

// One load per picture, shared by every stage on the page. A still is only
// usable when every file arrived: a missing layer would paint a gi black, and
// a missing head would show another face.
const loads = new Map();
function loadStill(still, heads) {
  const key = `${still.position}|${heads.key}`;
  if (!loads.has(key)) {
    const load = Promise.all(filesOf(still, heads).map((url) => new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(true);
      image.onerror = () => resolve(false);
      image.src = standingMediaUrl(url);
    }))).then((results) => {
      const complete = results.every(Boolean);
      // A failed load is not remembered, so the next stage tries again.
      if (!complete) loads.delete(key);
      return complete;
    });
    loads.set(key, load);
  }
  return loads.get(key);
}

// 'none' without a still, then 'loading', then 'ready' or 'error'. `lead` and
// `other` are the two athletes: their heads decide which files the picture needs.
export function useUnrealPositionStill(still, lead, other) {
  const [state, setState] = useState({ key: null, status: 'loading' });
  const heads = still ? standingHeadPictures(still, { lead, other }) : null;
  const key = still ? `${still.position}|${heads.key}` : null;
  useEffect(() => {
    if (!still) return undefined;
    let mounted = true;
    loadStill(still, heads).then((complete) => { if (mounted) setState({ key, status: complete ? 'ready' : 'error' }); });
    return () => { mounted = false; };
    // The picture is named by its key; `heads` is a new object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [still, key]);
  if (!still) return 'none';
  return state.key === key ? state.status : 'loading';
}

const beltColor = (athlete, status) => beltColors[status?.belt ?? athlete?.belt] ?? beltColors.white;

function PosePatch({ patch }) {
  return patch && <span className="unreal-standing-shoulder" style={{ ...patch.style, backgroundImage: `url(${standingMediaUrl(patch.url)})` }} />;
}

// Two Unreal athletes in a settled position, each with their own head and in
// their own gi and belt colors. The browser adds the gi layers; see
// src/unreal/positionStills.js, and src/unreal/athleteHeads.js for the heads.
export default function UnrealPositionStill({ still, ready, lead, other, leadBelt, otherBelt, label, standingIdle = false }) {
  const filterId = useId();
  const idle = standingIdle && still.position === 'standing';
  const tints = unrealPositionTints(still, { lead, other, leadBeltColor: beltColor(lead, leadBelt), otherBeltColor: beltColor(other, otherBelt) });
  const heads = standingHeadPictures(still, { lead, other });
  const fit = fittedStandingJackets(still, heads.layers);
  function layerStyle(tint) {
    const style = { backgroundImage: `url(${standingMediaUrl(heads.layers[tint.name] ?? tint.url)})`, backgroundColor: tint.color };
    const belt = standingBeltTint(tint, leadBelt?.stripes ?? lead?.stripes, otherBelt?.stripes ?? other?.stripes);
    if (belt) {
      style.backgroundImage += `, url("${belt}")`;
      style.backgroundBlendMode = 'multiply, normal';
    }
    return style;
  }
  return (
    <>
    {idle && <StandingIdleFilter id={filterId} />}
    <span className={`unreal-position-still ${ready ? 'is-ready' : ''}`.trim()} role="img" aria-label={label} data-position={still.position}
      style={idle ? { '--standing-idle': `url("#${filterId}")` } : undefined}>
      <img src={standingMediaUrl(heads.base)} alt="" width={still.width} height={still.height} draggable={false} />
      {heads.otherBase && <img className="unreal-position-other-base" src={standingMediaUrl(heads.otherBase)} alt="" width={still.width} height={still.height} draggable={false} />}
      {fit.map(patch => <PosePatch key={patch.layer} patch={patch} />)}
      {heads.heads.map((head) => (
        <img key={head.role} className="unreal-position-head" data-head={head.role} src={standingMediaUrl(head.url)} alt="" style={fittedStandingSprite(head, still)} draggable={false} />
      ))}
      {fittedStandingEyes(still, heads.heads).map(eye => <PosePatch key={eye.role} patch={eye} />)}
      {tints.map((tint) => (
        <span key={tint.name} className="unreal-position-layer" data-layer={tint.name} style={layerStyle(tint)}>
          <PosePatch patch={fittedStandingKit(fit, tint.name)} />
        </span>
      ))}
      {heads.hairs.map((hair) => (
        <img key={hair.role} className="unreal-position-hair" data-hair={hair.role} src={standingMediaUrl(hair.url)} alt="" style={fittedStandingSprite(hair, still)} draggable={false} />
      ))}
    </span>
    </>
  );
}
