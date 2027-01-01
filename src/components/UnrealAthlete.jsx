import { useEffect, useId, useState } from 'react';
import { beltColors } from '../data/curriculum.js';
import { clampStripes, MAX_STRIPES } from '../beltProgress.js';
import { UNREAL_ATHLETE, emblemAssets, patchEdge, unrealAthleteColors } from '../unreal/athlete.js';
import { frontGiField, hasFeminineBody } from '../unreal/athleteBody.js';
import { shavedCrownBottom, shavedCrownFace } from '../unreal/shavedCrown.js';
import { UNREAL_ATHLETE_FLOOR, fittedFloorStyle } from '../unreal/athleteFloor.js';
import { PUBLISHED_ATHLETE_PICTURE as PUBLISHED_PICTURE, athleteHeadPicture } from '../unreal/athleteHeads.js';
import FrontAppearance from './FrontAppearance.jsx';
import ProfileArms from './ProfileArms.jsx';
import './UnrealAthlete.css';

// Share pending loads and a few recent outfits. The pose reads the loaded
// images, so avoid keeping a full-size render for every face visited.
const loads = new Map();
function loadFile(url) {
  if (!loads.has(url)) {
    loads.set(url, new Promise((resolve) => {
      const image = new Image();
      image.onload = () => {
        if (loads.size > 24) loads.delete(loads.keys().next().value);
        resolve(image);
      };
      image.onerror = () => { loads.delete(url); resolve(false); };
      image.src = url;
    }));
  }
  return loads.get(url);
}

// After a picture failed to load it is tried again after these delays, in
// milliseconds; then the stand-in stays until the choice changes.
const RETRY_DELAYS = [4000, 15000];

// The picture to paint for the head a fighter chose. The base, the head laid
// over it and the gi layers arrive as separate files, and nothing shows until
// all of them can be painted in the same frame, so a gi never appears without
// the person wearing it. While another choice loads, the picture painted
// before stays (`changing` says one is on its way).
//
// A head is never painted in part. If only the picture laid over the head
// cannot load, the chosen face shows as its base picture has it. If a fitted
// body layer fails, the preset portrait or published athlete stands in. If a
// shared garment fails, the other layers can still show. Failed files are tried
// again; `attempt` counts the tries, so the page can load its own copies again
// (an element that failed keeps its broken picture while its address stays the
// same).
function useAthletePicture(wanted, handsOnHips) {
  const [decided, setDecided] = useState({ id: null, shown: null, pose: null, waiting: false, attempt: 0 });
  const [retry, setRetry] = useState({ id: null, count: 0 });
  const headUrl = wanted.head?.url ?? null;
  const hairUrl = wanted.hair?.url ?? null;
  const armsUrl = handsOnHips && (hasFeminineBody(wanted.key?.split('/')[0])
    ? '/assets/unreal-athlete/profile/hips-fitted.webp'
    : '/assets/unreal-athlete/profile/hips-standard.webp');
  // A picture is named by its files; `wanted` is a new object on every render.
  const id = [wanted.base, wanted.jacket, wanted.pants, wanted.belt, headUrl, hairUrl, armsUrl].join('|');
  const tries = retry.id === id ? retry.count : 0;
  useEffect(() => {
    let mounted = true;
    let timer = null;
    const body = [wanted.base, wanted.pants, wanted.belt].filter(Boolean);
    if (wanted.jacket !== PUBLISHED_PICTURE.jacket) body.push(wanted.jacket);
    const headFiles = [headUrl, hairUrl].filter(Boolean);
    const shared = wanted.pants ? [] : [PUBLISHED_PICTURE.jacket, UNREAL_ATHLETE.layers.pants, UNREAL_ATHLETE.layers.belt];
    const files = [...body, ...headFiles, ...shared];
    if (armsUrl) files.push(armsUrl);
    Promise.all(files.map(loadFile)).then((arrived) => {
      if (!mounted) return;
      const hasBody = arrived.slice(0, body.length).every(Boolean);
      const hasHead = arrived.slice(body.length, body.length + headFiles.length).every(Boolean);
      const fallback = wanted.fallbackPortrait ?? PUBLISHED_PICTURE;
      const shown = !hasBody ? fallback : hasHead ? wanted : { ...wanted, key: wanted.baseKey, head: null, hair: null };
      // Never cover a fallback body with a different fighter's sleeves.
      const arms = hasBody && armsUrl && arrived.at(-1);
      const pose = arms ? { arms, base: arrived[0] } : null;
      // `attempt` only ever grows, and only after a try that followed a failure: a new choice never changes it.
      // `waiting` says another try is on its way.
      const waiting = !arrived.every(Boolean) && tries < RETRY_DELAYS.length;
      setDecided((previous) => ({ id, shown, pose, waiting, attempt: tries > 0 ? previous.attempt + 1 : previous.attempt }));
      if (waiting) timer = setTimeout(() => setRetry({ id, count: tries + 1 }), RETRY_DELAYS[tries]);
    });
    return () => { mounted = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tries]);
  // A choice is on its way until it is decided, and for as long as a failed file is still to be tried again: the
  // stand-in shows another head than the pressed buttons, so the athlete keeps saying that it is working on it.
  return { shown: decided.shown, pose: decided.pose, changing: decided.id !== id || decided.waiting, attempt: decided.attempt };
}

// The Unreal athlete with the head and in the gi and belt colors of one
// fighter. The browser adds the gi layers to the base; see
// src/unreal/athlete.js for the arithmetic and src/unreal/athleteHeads.js for
// the head.
export default function UnrealAthlete({ fighter, belt = 'white', stripes = fighter?.stripes, className = '', label, transparent = false, handsOnHips = false }) {
  const wanted = athleteHeadPicture(fighter);
  if (wanted.portrait) {
    return <PresetPortrait picture={wanted} name={label || fighter?.name} className={className} />;
  }
  return <LayeredAthlete fighter={fighter} belt={belt} stripes={stripes} className={className} label={label} wanted={wanted} transparent={transparent} handsOnHips={handsOnHips} />;
}

function PresetPortrait({ picture, name, className }) {
  return (
    <span className={`unreal-athlete unreal-preset-portrait is-ready ${className}`.trim()} data-head={picture.key}>
      <img key={picture.key} src={picture.portrait} alt={name || 'Fighter portrait'} draggable={false} />
    </span>
  );
}

function JacketPatch({ fitted, jacketColor, emblem = 'lion' }) {
  if (emblem === 'none' || !Object.hasOwn(emblemAssets, emblem)) return null;
  return (
    <span
      className={`athlete-gi-patch${fitted ? ' fitted' : ''}`}
      data-garment="jacket"
      aria-hidden="true"
      style={{
        backgroundImage: `url(${emblemAssets[emblem]})`,
        '--patch-edge': patchEdge(jacketColor),
      }}
    />
  );
}

// The finished portrait is lit on black. Derive its alpha from the same pixels
// we display. Separate SVG garment images can shift on mobile Safari when the
// portrait is scaled, exposing the black background and cutting into the gi.
function AthleteOutline() {
  return <>
    {/* Ignore near-black background noise but keep the darkest gi swatch opaque. */}
    <feColorMatrix in="dressed" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  32 32 32 0 -.4" />
    {/* Close small dark gaps between strands of hair and in the folds. */}
    <feMorphology operator="dilate" radius=".008 .004" />
    <feMorphology operator="erode" radius=".008 .004" />
    <feGaussianBlur stdDeviation=".004 .002" result="outline" />
    <feComposite in="dressed" operator="in" in2="outline" />
  </>;
}

// Paint beneath the belt's lighting pass. The pigment extends past both
// edges and the hem so the actual woven tail defines the outline at any size.
const rankTints = Array.from({ length: MAX_STRIPES + 1 }, (_, count) => {
  const tape = Array.from({ length: count }, (_, i) =>
    `<path fill="#f7f3e9" transform="translate(${2.6*i} ${19*i})" d="M390 892 Q458 885 520 849 V861 Q458 897 390 904Z"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 1760" preserveAspectRatio="none">
    <path fill="#11141a" d="M390 874 Q460 872 520 829 V1020 H390Z"/>${tape}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
});

function LayeredAthlete({ fighter, belt, stripes, className, label, wanted, transparent, handsOnHips }) {
  const giFit = useId();
  const { shown, pose, changing, attempt } = useAthletePicture(wanted, handsOnHips);
  // Until the first picture is decided, the wanted one loads in place, unseen.
  const picture = shown ?? wanted;
  // Keep the fit and emblem registered to the visible body during a face change.
  const fitted = hasFeminineBody(picture.key?.split('/')[0]);
  const crown = shavedCrownFace(picture.key);
  // The files this athlete's own <img> elements have finished with. The first
  // time the athlete shows, its base and its head must be in the page, not only
  // in the browser's cache: a cache that has to ask the server again would let
  // the gi show a moment before the person. Once shown it stays shown; a later
  // choice swaps to files that are already loaded.
  const [inPage, setInPage] = useState({ base: null, head: null, hair: null });
  const [revealed, setRevealed] = useState(false);
  const whole = Boolean(shown) && inPage.base === picture.base
    && (!picture.head || inPage.head === picture.head.url)
    && (!picture.hair || inPage.hair === picture.hair.url);
  if (whole && !revealed) setRevealed(true);
  const settle = (part) => (event) => {
    const file = event.currentTarget.getAttribute('src');
    setInPage((current) => (current[part] === file ? current : { ...current, [part]: file }));
  };
  const colors = unrealAthleteColors(fighter, beltColors[belt]);
  if (picture.portrait) {
    return <PresetPortrait picture={picture} name={label || fighter?.name} className={className} />;
  }
  const layerUrl = (name) => picture[name] ?? UNREAL_ATHLETE.layers[name];
  const count = clampStripes(stripes);
  // After a try that followed a failure, every picture is a new element: one
  // that failed would keep its broken picture, since its address is unchanged.
  const layer = (name) => (
    <span
      key={`${name}-${attempt}`}
      className="unreal-athlete-layer"
      data-layer={name}
      style={{ backgroundImage: `url(${layerUrl(name)})`, backgroundColor: colors[name] }}
    />
  );
  return (<>
    <svg width="0" height="0" style={{ position: 'absolute', pointerEvents: 'none' }} aria-hidden="true">
      <filter id={giFit} x="0" y="0" width="1" height="1" filterUnits="objectBoundingBox" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
        <feImage href={frontGiField(fitted, Boolean(pose), crown)} x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="gi" />
        <feDisplacementMap in="SourceGraphic" in2="gi" xChannelSelector="R" yChannelSelector="G" scale=".08" result="fit" />
        {/* Smooth pixel steps on the displaced regions. Leave the eyes and facial features at native sharpness. */}
        {crown && <feConvolveMatrix in="fit" x=".37" y="0" width=".21" height={shavedCrownBottom(crown) / UNREAL_ATHLETE.height}
          order="3" kernelMatrix="1 2 1 2 10 2 1 2 1" result="crown" />}
        <feConvolveMatrix in="fit" x=".08" y=".14" width=".84" height=".36" order="3" kernelMatrix="1 2 1 2 18 2 1 2 1" result="cloth" />
        <feConvolveMatrix in="fit" x=".2" y=".58" width=".29" height=".31" order="3" kernelMatrix="1 2 1 2 18 2 1 2 1" result="far" />
        <feConvolveMatrix in="fit" x=".49" y=".58" width=".31" height=".35" order="3" kernelMatrix="1 2 1 2 18 2 1 2 1" result="near" />
        <feMerge result="dressed"><feMergeNode in="SourceGraphic" />{crown && <feMergeNode in="crown" />}<feMergeNode in="cloth" /><feMergeNode in="far" /><feMergeNode in="near" /></feMerge>
        {transparent && <AthleteOutline />}
      </filter>
    </svg>
    <span
      className={`unreal-athlete ${revealed ? 'is-ready' : ''} ${changing ? 'is-changing' : ''} ${className}`.replace(/\s+/g, ' ').trim()}
      role="img"
      aria-label={label ?? `${fighter?.name || 'Fighter'}, Unreal athlete`}
      data-head={picture.key ?? 'published'}
      style={{ filter: `url("#${giFit}")` }}
    >
      {/* A file that fails here settles too, so nothing can hide the athlete for good. */}
      <img key={`base-${attempt}`} src={picture.base} alt="" width={UNREAL_ATHLETE.width} height={UNREAL_ATHLETE.height} draggable={false} onLoad={settle('base')} onError={settle('base')} />
      {picture.head && <img key={`head-${attempt}`} className="unreal-athlete-head" src={picture.head.url} alt="" style={picture.head.style} draggable={false} onLoad={settle('head')} onError={settle('head')} />}
      {!changing && <FrontAppearance fighter={fighter} picture={picture} />}
      {layer('jacket')}
      {layer('pants')}
      <span key={`belt-${attempt}`} className="unreal-athlete-layer" data-layer="belt" data-stripes={count}
        style={{
          backgroundImage: `url(${layerUrl('belt')}), ${rankTints[count]}`,
          backgroundColor: colors.belt,
          backgroundBlendMode: 'multiply, normal',
          // Each lighting pass has a detached fleck beyond the right hip.
          clipPath: `inset(2px ${fitted ? 32.5 : 30}% 2px 2px)`,
        }} />
      {pose && <ProfileArms pose={pose} fighter={fighter} jacket={colors.jacket} />}
      <JacketPatch fitted={fitted} emblem={fighter?.emblem} jacketColor={colors.jacket} />
      {picture.hair && <img key={`hair-${attempt}`} className="unreal-athlete-hair" src={picture.hair.url} alt="" style={picture.hair.style} draggable={false} onLoad={settle('hair')} onError={settle('hair')} />}
    </span>
  </>);
}

// The large stage used by the Fighter Creator and the rank path. The athlete
// stands on a tatami mat (src/unreal/athleteFloor.js): the lit floor, and the
// athlete's outline that keeps it behind him. Both files stay in the page, and
// the floor is painted only once both have loaded there: without the outline it
// would lie over his legs. If either fails, the stage is the black studio.
export function UnrealAthleteStage({ fighter, beltStatus, className = '', auraColor = '#8a5cff', handsOnHips = false, children }) {
  const [inPage, setInPage] = useState({ picture: false, silhouette: false });
  const settle = (part) => async (event) => {
    const loaded = event.type === 'load';
    const value = loaded && part === 'silhouette' ? await fittedFloorStyle(event.currentTarget, frontGiField(false)) : loaded;
    setInPage((current) => (current[part] === value ? current : { ...current, [part]: value }));
  };
  const onMat = inPage.picture && inPage.silhouette;
  if (athleteHeadPicture(fighter).portrait) {
    return (
      <div className={`profile-art unreal-athlete-stage preset-stage ${className}`.trim()}>
        <UnrealAthlete fighter={fighter} className="unreal-athlete-stage-figure" />
        {children}
      </div>
    );
  }
  return (
    <div className={`profile-art unreal-athlete-stage ${onMat ? 'has-floor' : ''} ${className}`.replace(/\s+/g, ' ').trim()} style={{ '--athlete-aura': auraColor }}>
      <UnrealAthlete fighter={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} className="unreal-athlete-stage-figure" handsOnHips={handsOnHips} />
      <span className="unreal-athlete-floor-files" hidden>
        <img src={UNREAL_ATHLETE_FLOOR.picture.url} alt="" onLoad={settle('picture')} onError={settle('picture')} />
        <img src={UNREAL_ATHLETE_FLOOR.silhouette.url} alt="" onLoad={settle('silhouette')} onError={settle('silhouette')} />
      </span>
      {onMat && (
        <span className="unreal-athlete-floor" data-floor={UNREAL_ATHLETE_FLOOR.surface.id} style={inPage.silhouette} aria-hidden="true" />
      )}
      {children}
    </div>
  );
}
