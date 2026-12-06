import { useEffect, useMemo, useRef, useState } from 'react';
import { ImageOff, LoaderCircle, RotateCcw } from 'lucide-react';
import { getArenaPositionLabel, getArenaSnapshot } from '../arena/outcome.js';
import { getArenaAppearanceKey, renderArenaAppearance } from '../arena/appearance.js';
import { usesUnrealAthlete } from '../unreal/athlete.js';
import { athleteFace, hasRenderedHair } from '../unreal/athleteHeadOptions.js';
import { standingBaseUrl, standingHeadPictures } from '../unreal/athleteHeads.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import { classicStandIn } from '../unreal/athleteStandIn.js';
import { chooseUnrealPositionStill } from '../unreal/positionStills.js';
import UnrealPositionStill, { useUnrealPositionStill } from './UnrealPositionStill.jsx';
import './GrapplingSnapshotStage.css';

function AthleteKey({ athlete, role, player }) {
  const portrait = usesUnrealAthlete(athlete) && athleteFace(athlete.athleteFace).portrait;
  return <div className="snapshot-athlete">
    {portrait && (athlete.athleteHairStyled
      ? <span className="mini-portrait snapshot-preset-portrait" aria-hidden="true"><UnrealAthlete fighter={athlete} /></span>
      : <img className="snapshot-preset-portrait" src={portrait} alt="" />)}
    <span className="snapshot-kit" aria-hidden="true"><i style={{ background: athlete.giTop }} /><i style={{ background: athlete.giPants }} /></span>
    <span><span>{player ? 'You' : athlete.name}</span><small>{role}</small></span>
  </div>;
}

export default function GrapplingSnapshotStage({ state, fighter, opponent, fighterBelt, opponentBelt, result, onReplay, compact = false, unrealStills = true }) {
  const canvasRef = useRef(null);
  const [renderStatus, setRenderStatus] = useState({ key: null, status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [replay, setReplay] = useState(0);
  const snapshot = getArenaSnapshot(state);
  // In the classic picture a player with the Unreal athlete is drawn with the
  // nearest classic skin tone, hairstyle and hair color to the head chosen in
  // the Fighter Creator (src/unreal/athleteStandIn.js). The stand-in keeps the
  // head fields and the gi colors, so the Unreal still reads it the same way.
  const player = useMemo(() => classicStandIn(fighter), [fighter]);
  const lead = snapshot.leadSide === 'opponent' ? opponent : player;
  const other = snapshot.leadSide === 'opponent' ? player : opponent;
  const leadBelt = snapshot.leadSide === 'opponent' ? opponentBelt : fighterBelt;
  const otherBelt = snapshot.leadSide === 'opponent' ? fighterBelt : opponentBelt;
  const appearanceKey = getArenaAppearanceKey(snapshot.key, lead, other, leadBelt, otherBelt);
  const sceneKey = `${snapshot.key}-${snapshot.leadSide}-${appearanceKey}`;
  const renderKey = `${sceneKey}-${attempt}-${replay}`;
  // A player who chose the Unreal athlete sees the Unreal still for this
  // position when one exists and is not held back
  // (HELD_UNREAL_POSITION_STILLS), with the head chosen in the Fighter Creator
  // on the player's athlete. The classic picture stays as the fallback if any
  // of its files cannot load, and for every position Unreal has not rendered.
  // A caller whose words describe the classic picture turns the stills off.
  const unreal = unrealStills && usesUnrealAthlete(fighter) ? chooseUnrealPositionStill(snapshot) : null;
  const stillStatus = useUnrealPositionStill(unreal?.still ?? null, lead, other);
  const showStill = Boolean(unreal) && stillStatus !== 'error';
  const status = showStill ? stillStatus : renderStatus.key === renderKey ? renderStatus.status : 'loading';
  useEffect(() => {
    if (showStill) return undefined;
    let cancelled = false;
    const setStatus = (nextStatus) => setRenderStatus({ key: renderKey, status: nextStatus });
    setStatus('loading');
    const buffer = document.createElement('canvas');
    const context = buffer.getContext('2d', { willReadFrequently: true });
    const render = context ? renderArenaAppearance(context, { key: snapshot.key, primary: lead, secondary: other, primaryBelt: leadBelt, secondaryBelt: otherBelt }) : Promise.reject(new Error('Canvas unavailable'));
    render.then(() => {
      if (cancelled || !canvasRef.current) return;
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      canvas.width = buffer.width;
      canvas.height = buffer.height;
      ctx.drawImage(buffer, 0, 0);
      setStatus('ready');
    }).catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; };
  }, [renderKey, showStill]);

  const label = getArenaPositionLabel(state);
  const exact = showStill ? unreal.exact : snapshot.exactPositionAvailable;
  const preset = usesUnrealAthlete(fighter) && athleteFace(fighter.athleteFace);
  // What the picture shows of each athlete. A player with the Unreal athlete
  // chose no classic hairstyle, skin tone or emblem: the classic picture draws
  // the stand-in look, and says so.
  let worn = 'Each athlete wears their selected gi colors, hair, skin tone, belt, emblem and aura.';
  let caption = 'Position snapshot · your appearance';
  if (preset?.standing && showStill &&
      standingHeadPictures(unreal.still, { lead, other }).base === standingBaseUrl(unreal.still, snapshot.leadSide === 'opponent' ? 'other' : 'lead', preset.id)) {
    worn = `The athlete wearing your gi and belt colors has your selected ${preset.label} face.`;
    if (fighter.athleteHairStyled) worn += ' The standing view shows this face’s original haircut.';
    caption = `Unreal Engine · ${preset.label} · your gi and belt colors`;
  } else if (preset?.portrait && (showStill || !fighter.athleteHairStyled)) {
    worn = 'Demonstration athletes wear the selected gi and belt colors.';
    caption = 'Demonstration athletes · your gi and belt colors';
  } else if (showStill && fighter.athleteHair && !hasRenderedHair(fighter.athleteHair)) {
    worn = 'Your athlete wears the selected gi colors and this face’s original haircut.';
    caption = 'Unreal Engine · your face and gi colors';
  } else if (showStill) {
    worn = 'Rendered in Unreal Engine. Each athlete wears their own gi and belt colors. Your athlete has the face, hair and beard you chose.';
    caption = 'Unreal Engine · your face, hair, gi and belt colors';
  } else if (usesUnrealAthlete(fighter)) {
    worn = 'Classic art. Each athlete wears their own gi and belt colors. Your athlete has your hair color and a similar haircut.';
    caption = 'Classic art · your gi colors, hair color and a similar haircut';
  }
  const description = exact
    ? `${label}. ${snapshot.topSide ? `${snapshot.topSide === 'fighter' ? fighter.name : opponent.name} is on top.` : snapshot.controlSide ? `${snapshot.controlSide === 'fighter' ? fighter.name : opponent.name} holds control.` : 'Both athletes are in a neutral position.'} ${worn}`
    : `General grappling reference. The exact ${label.toLowerCase()} setup is not pictured. Follow the technique steps and position labels.`;
  return <figure className={`grappling-snapshot-stage ${compact ? 'compact' : ''}`} data-position={snapshot.key} data-top-side={snapshot.topSide ?? 'neutral'} data-control-side={snapshot.controlSide ?? 'neutral'} data-ready={status} data-picture={showStill ? 'unreal' : 'classic'}>
    <div className="snapshot-image-wrap" key={`${sceneKey}-${replay}`}>
      {showStill
        ? <UnrealPositionStill still={unreal.still} ready={status === 'ready'} lead={lead} other={other} leadBelt={leadBelt} otherBelt={otherBelt} label={description} />
        : <canvas ref={canvasRef} className={`snapshot-canvas ${status === 'ready' ? 'is-ready' : ''}`} role="img" aria-label={description} />}
      {status !== 'ready' && <div className="snapshot-loading" role="status" aria-live="polite">
        {status === 'error' ? <><ImageOff size={24} /><span>{result ? 'The position image could not load. Your match result is shown below.' : 'The position image could not load. Try loading it again.'}</span><button onClick={() => setAttempt((value) => value + 1)}><RotateCcw size={15} />Retry image</button></> : <><LoaderCircle size={22} className="snapshot-spinner" /><span>Preparing your arena…</span></>}
      </div>}
      {status === 'ready' && result && <span className="snapshot-round">Exchange {result.round} settled</span>}
    </div>
    <figcaption className="snapshot-caption">
      <div className="snapshot-position"><span>{label}</span><small>{exact ? caption : 'General reference · exact setup not pictured'}</small></div>
      <div className="snapshot-identities"><AthleteKey athlete={fighter} player role={getArenaPositionLabel(state, 'fighter')} /><AthleteKey athlete={opponent} role={getArenaPositionLabel(state, 'opponent')} /></div>
      {result && <button className="snapshot-replay" aria-label="Review the settled position" disabled={status !== 'ready'} onClick={() => { setReplay((value) => value + 1); onReplay?.(); }}><RotateCcw size={16} /><span>Review</span></button>}
    </figcaption>
  </figure>;
}
