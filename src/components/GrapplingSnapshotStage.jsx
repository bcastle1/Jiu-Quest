import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ImageOff, LoaderCircle, RotateCcw } from 'lucide-react';
import { getArenaPositionLabel, getArenaSnapshot } from '../arena/outcome.js';
import { positionPose } from '../arena/continuity.js';
import { studyPair, studyRank } from '../unreal/studyCast.js';
import { getArenaAppearanceKey, renderArenaAppearance } from '../arena/appearance.js';
import { usesUnrealAthlete } from '../unreal/athlete.js';
import { athleteFace, athleteHeadOf, usesPresetHair } from '../unreal/athleteHeadOptions.js';
import { selectedAthleteSkinTone } from '../unreal/athleteSkin.js';
import { needsStandingFacialHair } from '../unreal/standingFacialHair.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import { illustratedStandIn } from '../unreal/athleteStandIn.js';
import { drawNeutral } from '../unreal/stanceCanvas.js';
import { referenceNeckFit, referenceShoulders } from '../unreal/standingPoseFit.js';
import { chooseUnrealPositionStill } from '../unreal/positionStills.js';
import UnrealPositionStill, { useUnrealPositionStill } from './UnrealPositionStill.jsx';
import ReferenceBeltPanels from './ReferenceBeltPanels.jsx';
import './GrapplingSnapshotStage.css';

const needsStandingLayers = athlete => usesUnrealAthlete(athlete) && Boolean(
  selectedAthleteSkinTone(athlete) || needsStandingFacialHair(athlete) ||
  (!usesPresetHair(athlete) && athleteHeadOf(athlete).hair === 'shaved')
);

function AthleteKey({ athlete, role, player }) {
  const unreal = usesUnrealAthlete(athlete);
  const portrait = unreal && athleteFace(athlete.athleteFace).portrait;
  return <div className="snapshot-athlete">
    {unreal && (!portrait || athlete.athleteHairStyled || needsStandingLayers(athlete)
      ? <span className="mini-portrait snapshot-preset-portrait" aria-hidden="true"><UnrealAthlete fighter={athlete} /></span>
      : <img className="snapshot-preset-portrait" src={portrait} alt="" />)}
    <span className="snapshot-kit" aria-hidden="true"><i style={{ background: athlete.giTop }} /><i style={{ background: athlete.giPants }} /></span>
    <span><span>{player ? 'You' : athlete.name}</span><small>{role}</small></span>
  </div>;
}

// A skipped film, a held exchange or a basic action can all be the next
// move's starting pose. Render the same Unreal sample and cast as the film.
// The Lab picture remains available without WebGL or a matching track.
export default function GrapplingSnapshotStage({ arenaPair = false, ...input }) {
  const { state, fighter, opponent } = input;
  const result = state.result;
  const pose = arenaPair && (result
    ? result.finished && !result.move?.arenaEnd ? result.openingPose : result.endPose
    : positionPose(state));
  const props = {
    ...input,
    fighterBelt: studyRank(fighter, 'fighter', input.fighterBelt),
    opponentBelt: studyRank(opponent, 'opponent', input.opponentBelt),
  };
  if (!pose) return <PositionPicture {...props} />;
  const pair = studyPair(fighter, opponent, props.fighterBelt, props.opponentBelt);
  const key = [pose.slug, pose.end, pose.seated, pose.opponentWins, ...pair].join('|');
  return <ArenaPair key={key} pose={pose} pair={pair} {...props} />;
}

function ArenaPair({ pose, pair, heldFrame, ...props }) {
  const { state, fighter, opponent } = props;
  const canvas = useRef(null);
  const [status, setStatus] = useState('loading');
  const snapshot = getArenaSnapshot(state);
  const last = heldFrame?.current;
  const cover = last && (last.pose === pose || last.pose === state.result?.openingPose) ? last.image : null;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let room;
    const fail = () => {
      if (signal.aborted) return;
      setStatus('error');
      controller.abort();
    };
    canvas.current.addEventListener('webglcontextlost', fail, { signal });
    const timer = setTimeout(fail, 12000);
    async function load() {
      const { mountStudy } = await import('../unreal/studyPlayer.js');
      if (signal.aborted) return;
      await mountStudy({
        canvas: canvas.current, cast: pair, signal, slug: pose.slug, opponentWins: pose.opponentWins,
        fixedPose: pose.seated ? 'seated' : pose.end ? 'last' : 'first',
      });
      clearTimeout(timer);
      if (signal.aborted) return;
      if (heldFrame) {
        const image = document.createElement('canvas');
        image.width = canvas.current.width;
        image.height = canvas.current.height;
        const capture = () => {
          image.getContext('2d')?.drawImage(canvas.current, 0, 0);
          heldFrame.current = { pose, image };
        };
        capture();
        // The dojo texture can arrive after the first WebGL draw.
        if (!canvas.current.dataset.setting) {
          room = new MutationObserver(() => { room.disconnect(); if (!signal.aborted) capture(); });
          room.observe(canvas.current, { attributes: true, attributeFilter: ['data-setting'] });
        }
      }
      setStatus('ready');
    }
    load().catch(fail);
    return () => { clearTimeout(timer); room?.disconnect(); controller.abort(); };
  }, []); // Keyed by both uniforms, both athletes and the exact sample.
  if (status === 'error') return <PositionPicture {...props} />;
  return <figure className="grappling-snapshot-stage arena-pair" data-picture="unreal"
    data-position={snapshot.key} data-ready={status} data-pose={pose.slug}
    data-top-side={snapshot.topSide ?? 'neutral'} data-control-side={snapshot.controlSide ?? 'neutral'}>
    <div className="snapshot-image-wrap">
      <canvas className="arena-pair-canvas" ref={canvas} role="img"
        aria-label={fighter.name + ' · ' + snapshot.label + '. ' + opponent.name + ' · ' + getArenaPositionLabel(state, 'opponent')} />
      {status !== 'ready' && (cover ? <canvas className="arena-held-frame" aria-hidden="true"
        width={cover.width} height={cover.height} ref={node => { node?.getContext('2d')?.drawImage(cover, 0, 0); }} />
        : <div className="snapshot-loading" role="status">Preparing fighters…</div>)}
    </div>
    <figcaption className="snapshot-caption">
      <div className="snapshot-position"><span>{snapshot.label}</span></div>
      <div className="snapshot-identities">
        <AthleteKey athlete={fighter} player role={snapshot.label} />
        <AthleteKey athlete={opponent} role={getArenaPositionLabel(state, 'opponent')} />
      </div>
    </figcaption>
  </figure>;
}

function PositionPicture(props) {
  const { state } = props;
  const imageRef = useRef(null);
  const [status, setStatus] = useState('loading');
  const pose = state.result ? state.result.endPose : positionPose(state);
  if (!pose?.seated || status === 'error') return <ClassicPositionPicture {...props} />;
  const snapshot = getArenaSnapshot(state);
  return <figure className="grappling-snapshot-stage arena-pair" data-picture="reference"
    data-position={snapshot.key} data-ready={status}
    data-top-side={snapshot.topSide ?? 'neutral'} data-control-side={snapshot.controlSide ?? 'neutral'}>
    <div className="snapshot-image-wrap">
      <img ref={imageRef} className="arena-pair-canvas" src="/assets/arena/seated-guard.webp"
        alt="A seated fighter faces a standing opponent in open guard."
        onLoad={() => setStatus('ready')} onError={() => setStatus('error')} />
      {status === 'ready' && <ReferenceBeltPanels position="seated-guard" imageRef={imageRef}
        playerLeads={snapshot.leadSide === 'fighter'} fighterBelt={props.fighterBelt} opponentBelt={props.opponentBelt} />}
    </div>
    <figcaption className="snapshot-caption">
      <div className="snapshot-position"><span>{snapshot.label}</span><small>Seated guard · position reference</small></div>
    </figcaption>
  </figure>;
}

function ClassicPositionPicture({ state, fighter, opponent, fighterBelt, opponentBelt, result, onReplay, compact = false, unrealStills = true, standingCast = false, techniqueName }) {
  const canvasRef = useRef(null);
  const neckFilter = useId();
  const [renderStatus, setRenderStatus] = useState({ key: null, status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [replay, setReplay] = useState(0);
  const snapshot = getArenaSnapshot(state);
  // In the classic picture a player with the Unreal athlete is drawn with the
  // nearest classic skin tone, hairstyle and hair color to the head chosen in
  // the Fighter Creator (src/unreal/athleteStandIn.js). The stand-in keeps the
  // head fields and the gi colors, so the Unreal still reads it the same way.
  const player = useMemo(() => illustratedStandIn(fighter), [fighter]);
  const rival = useMemo(() => illustratedStandIn(opponent), [opponent]);
  const lead = snapshot.leadSide === 'opponent' ? rival : player;
  const other = snapshot.leadSide === 'opponent' ? player : rival;
  const leadBelt = snapshot.leadSide === 'opponent' ? opponentBelt : fighterBelt;
  const otherBelt = snapshot.leadSide === 'opponent' ? fighterBelt : opponentBelt;
  const appearanceKey = getArenaAppearanceKey(snapshot.key, lead, other, leadBelt, otherBelt);
  const sceneKey = `${snapshot.key}-${snapshot.leadSide}-${appearanceKey}`;
  const mixedStanding = standingCast && unrealStills && snapshot.family === 'standing' &&
    (!usesUnrealAthlete(fighter) || !usesUnrealAthlete(opponent));
  // A player who chose the Unreal athlete sees the Unreal still for this
  // position when one exists and is not held back
  // (HELD_UNREAL_POSITION_STILLS), with each saved look on its own athlete.
  // The classic picture stays as the fallback if any
  // of its files cannot load, and for every position Unreal has not rendered.
  // A caller whose words describe the classic picture turns the stills off.
  const unreal = unrealStills && !mixedStanding && usesUnrealAthlete(fighter) ? chooseUnrealPositionStill(snapshot) : null;
  const composedStanding = mixedStanding || (Boolean(unreal) && (needsStandingLayers(lead) || needsStandingLayers(other)));
  const castKey = composedStanding ? JSON.stringify({ fighter: lead, opponent: other, fighterBelt: leadBelt, opponentBelt: otherBelt }) : '';
  const renderKey = `${sceneKey}-${attempt}-${replay}-${castKey}`;
  const stillStatus = useUnrealPositionStill(composedStanding ? null : unreal?.still ?? null, lead, other);
  const showStill = !composedStanding && Boolean(unreal) && stillStatus !== 'error';
  const fitNeck = composedStanding || (showStill && unreal.still.sourceSequence === referenceNeckFit.sequence);
  const status = showStill ? stillStatus : renderStatus.key === renderKey ? renderStatus.status : 'loading';
  useEffect(() => {
    if (showStill) return undefined;
    let cancelled = false;
    const setStatus = (nextStatus) => setRenderStatus({ key: renderKey, status: nextStatus });
    setStatus('loading');
    const buffer = document.createElement('canvas');
    const context = buffer.getContext('2d', { willReadFrequently: true });
    const render = composedStanding
      ? drawNeutral('side', JSON.parse(castKey))
      : context && renderArenaAppearance(context, { key: snapshot.key, primary: lead, secondary: other, primaryBelt: leadBelt, secondaryBelt: otherBelt }).then(() => buffer);
    Promise.resolve(render).then(image => {
      if (!image) throw new Error('Canvas unavailable');
      if (cancelled || !canvasRef.current) return;
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      canvas.width = image.width;
      canvas.height = image.height;
      ctx.drawImage(image, 0, 0);
      setStatus('ready');
    }).catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; };
  }, [renderKey, showStill]);

  const label = getArenaPositionLabel(state);
  const exact = unreal && (showStill || composedStanding) ? unreal.exact : snapshot.exactPositionAvailable;
  const preset = usesUnrealAthlete(fighter) && athleteFace(fighter.athleteFace);
  // The illustrated positions approximate a selected 3D haircut using the Classic palette.
  let worn = 'Each athlete wears their selected gi colors, hair, skin tone, belt, emblem and aura.';
  let caption = 'Position snapshot · your appearance';
  if (composedStanding) {
    worn = 'Both athletes wear their selected faces, hairstyles, skin tones and gi and belt colors.';
    caption = 'Your fighters · standing stance';
  } else if (preset?.standing && showStill) {
    worn = 'The athlete wearing your gi and belt colors has your selected face, hairstyle and hair color.';
    caption = 'Unreal Engine · your face, hair, gi and belt colors';
  } else if (preset?.portrait && (showStill || !fighter.athleteHairStyled)) {
    worn = 'Demonstration athletes wear the selected gi and belt colors.';
    caption = 'Demonstration athletes · your gi and belt colors';
  } else if (showStill) {
    worn = 'Rendered in Unreal Engine. Each athlete wears their own gi and belt colors. Your athlete has the face, hair and beard you chose.';
    caption = 'Unreal Engine · your face, hair, gi and belt colors';
  } else if (usesUnrealAthlete(fighter)) {
    worn = 'Classic art. Each athlete wears their own gi and belt colors. Your athlete has your hair color and a similar haircut.';
    caption = 'Classic art · your gi colors, hair color and a similar haircut';
  }
  const description = techniqueName
    ? `Position reference for ${techniqueName}. ${label}. ${worn}`
    : exact
    ? `${label}. ${snapshot.topSide ? `${snapshot.topSide === 'fighter' ? fighter.name : opponent.name} is on top.` : snapshot.controlSide ? `${snapshot.controlSide === 'fighter' ? fighter.name : opponent.name} holds control.` : 'Both athletes are in a neutral position.'} ${worn}`
    : `General grappling reference. The exact ${label.toLowerCase()} setup is not pictured. Follow the technique steps and position labels.`;
  return <figure className={`grappling-snapshot-stage ${compact ? 'compact' : ''}`} data-position={snapshot.key} data-top-side={snapshot.topSide ?? 'neutral'} data-control-side={snapshot.controlSide ?? 'neutral'} data-ready={status} data-picture={showStill || composedStanding ? 'unreal' : 'classic'}>
    {fitNeck && <svg width="0" height="0" style={{ position: 'absolute', pointerEvents: 'none' }} aria-hidden="true">
      <filter id={neckFilter} x="0" y="0" width="1" height="1" filterUnits="objectBoundingBox" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
        <feImage href={referenceNeckFit.grid} x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="neck-field" />
        <feDisplacementMap in="SourceGraphic" in2="neck-field" x=".26" y="0" width=".24" height=".33" xChannelSelector="R" yChannelSelector="G" scale={referenceNeckFit.fraction} result="fitted" />
        <feMerge result="collar"><feMergeNode in="SourceGraphic" /><feMergeNode in="fitted" /></feMerge>
        <feImage href={referenceShoulders} x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="shoulder-field" />
        <feDisplacementMap in="collar" in2="shoulder-field" xChannelSelector="R" yChannelSelector="G" scale=".06" />
      </filter>
    </svg>}
    <div className="snapshot-image-wrap" key={`${sceneKey}-${replay}`} style={fitNeck && status === 'ready' ? { filter: `url("#${neckFilter}")` } : undefined}>
      {showStill
        ? <UnrealPositionStill still={unreal.still} ready={status === 'ready'} lead={lead} other={other} leadBelt={leadBelt} otherBelt={otherBelt} label={description} />
        : <canvas ref={canvasRef} className={`snapshot-canvas ${status === 'ready' ? 'is-ready' : ''}`} role="img" aria-label={description} />}
      {status !== 'ready' && <div className="snapshot-loading" role="status" aria-live="polite">
        {status === 'error' ? <><ImageOff size={24} /><span>{result ? 'The position image could not load. Your match result is shown below.' : 'The position image could not load. Try loading it again.'}</span><button onClick={() => setAttempt((value) => value + 1)}><RotateCcw size={15} />Retry image</button></> : <><LoaderCircle size={22} className="snapshot-spinner" /><span>Preparing your arena…</span></>}
      </div>}
      {status === 'ready' && result && <span className="snapshot-round">Exchange {result.round} settled</span>}
    </div>
    <figcaption className="snapshot-caption">
      <div className="snapshot-position"><span>{techniqueName ?? label}</span><small>{techniqueName ? `Position reference · ${label}` : exact ? caption : 'General reference · exact setup not pictured'}</small></div>
      <div className="snapshot-identities"><AthleteKey athlete={fighter} player role={getArenaPositionLabel(state, 'fighter')} /><AthleteKey athlete={opponent} role={getArenaPositionLabel(state, 'opponent')} /></div>
      {result && !techniqueName && <button className="snapshot-replay" aria-label="Review the settled position" disabled={status !== 'ready'} onClick={() => { setReplay((value) => value + 1); onReplay?.(); }}><RotateCcw size={16} /><span>Review</span></button>}
    </figcaption>
  </figure>;
}
