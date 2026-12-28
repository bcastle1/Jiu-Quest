import { useEffect, useRef, useState } from 'react';
import { Pause, Play, SkipForward } from 'lucide-react';
import { MATCH_GREETING, prefersReducedMotion } from '../unreal/matchMoments.js';
import { studyPair } from '../unreal/studyCast.js';
import { findStance } from '../unreal/stances.js';
import PersonalizedStance from './PersonalizedStance.jsx';

// Keep the existing animated wardrobe available on devices without WebGL 2.
export default function StandingPair(props) {
  const [unavailable, setUnavailable] = useState(false);
  const legacy = new URLSearchParams(globalThis.location?.search).get('stancePlayer') === 'legacy';
  if (unavailable || legacy || typeof WebGL2RenderingContext === 'undefined' || typeof DecompressionStream === 'undefined') {
    return <PersonalizedStance {...props} />;
  }
  return <SkeletalPair {...props} onFallback={() => setUnavailable(true)} />;
}

function SkeletalPair({ fighter, opponent, fighterBelt, opponentBelt, moveId, moveLabel, compact, opponentMoveId,
  camera: selectedCamera, onCameraChange, wantsPlay, onWantsPlayChange, onDone, onFallback }) {
  const greeting = moveId === MATCH_GREETING;
  const first = greeting ? 'greeting' : findStance(fighter?.stance).id;
  const second = greeting ? 'greeting' : findStance(opponent?.stance).id;
  const cast = studyPair(fighter, opponent, fighterBelt, opponentBelt);
  const identity = cast.join('~');
  const [ownPlay, setPlay] = useState(() => !prefersReducedMotion());
  const [ownCamera, setCamera] = useState('side');
  const [ready, setReady] = useState(null);
  const [instance, setInstance] = useState(null);
  const camera = selectedCamera || ownCamera;
  const playing = greeting || (wantsPlay ?? ownPlay);
  const canvas = useRef(null);
  const callbacks = useRef(null);
  callbacks.current = { onFallback, onWantsPlayChange, onDone };

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    function reduce() {
      if (!query.matches) return;
      setPlay(false);
      callbacks.current.onWantsPlayChange?.(false);
      if (greeting) callbacks.current.onDone?.(MATCH_GREETING);
    }
    query?.addEventListener('change', reduce);
    return () => query?.removeEventListener('change', reduce);
  }, [greeting]);

  useEffect(() => {
    const element = canvas.current;
    const controller = new AbortController();
    const signal = controller.signal;
    const fail = () => { if (!signal.aborted) callbacks.current.onFallback(); };
    element.addEventListener('webglcontextlost', fail, { signal });
    const timer = setTimeout(fail, 15000);
    import('../unreal/studyPlayer.js').then(async ({ mountStanding }) => {
      if (signal.aborted) return;
      const controls = await mountStanding({ canvas: element, cast, signal, fail,
        done: () => { if (!signal.aborted) callbacks.current.onDone?.(MATCH_GREETING); } });
      if (!signal.aborted) setInstance({ identity, controls, timer, signal });
    }).catch(fail);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [identity]);

  const live = instance?.identity === identity && !instance.signal.aborted ? instance : null;
  useEffect(() => {
    if (!live) return;
    let current = true;
    live.controls.select(first,second).then(shown => {
      if (shown && current && !live.signal.aborted) {
        clearTimeout(live.timer);
        setReady(live);
      }
    });
    return () => { current = false; };
  }, [live,first,second]);
  useEffect(() => { live?.controls.view(camera); }, [live,camera]);
  useEffect(() => { live?.controls.play(playing); }, [live,playing]);

  const label = moveLabel || 'Standing stance';
  const name = fighter?.name || 'Your fighter', rival = opponent?.name || 'Opponent';
  return <section className={'unreal-clip-stage is-standing-pair' + (compact ? ' compact' : '') + (greeting ? ' is-moment' : '')}
    aria-label={label + ', 3D animation'} data-kind={greeting ? 'moment' : 'stance'}
    data-move={moveId} data-camera={camera} data-opponent-move={opponentMoveId} data-setting="indoor-dojo">
    <header className="unreal-clip-heading"><span>3D animation</span><strong>{label}</strong></header>
    <div className="unreal-clip-viewport">
      <canvas key={identity} ref={canvas} role="img" className="stance-animation-canvas" data-move={moveId}
        width="1280" height="720" aria-label={greeting ? name + ' and ' + rival + ' greet each other.'
          : name + ' in ' + findStance(fighter?.stance).label + ' and ' + rival + ' in ' + findStance(opponent?.stance).label + ', ' + camera + ' view.'} />
      {(!live || ready !== live) && <span className="stance-loading" role="status">Preparing your fighters…</span>}
    </div>
    <div className="unreal-clip-controls">
      {greeting ? <button type="button" className="unreal-clip-play unreal-clip-skip" onClick={() => onDone?.(moveId)}>
        <SkipForward size={16} aria-hidden="true"/>Skip
      </button> : <>
        <button type="button" className="unreal-clip-play" onClick={() => {
          setPlay(!playing); onWantsPlayChange?.(!playing);
        }}>{playing ? <Pause size={16} aria-hidden="true"/> : <Play size={16} aria-hidden="true"/>}{playing ? 'Pause' : 'Play'}</button>
        <div className="unreal-clip-cameras" role="group" aria-label="Camera view">
          {['side','front'].map(view => <button key={view} type="button" aria-pressed={camera === view}
            onClick={() => { setCamera(view); onCameraChange?.(view); }}>{view === 'side' ? 'Side' : 'Front'}</button>)}
        </div>
      </>}
    </div>
    <div className="unreal-clip-legend">
      {[name + ' (you)',rival].map((title,i) => {
        const fields = cast[i].split('.');
        return <span key={i}><i aria-hidden="true"
          style={{ background:'linear-gradient(135deg,#' + fields[8] + ' 50%,#' + fields[9] + ' 50%)' }}/>{title}</span>;
      })}
    </div>
  </section>;
}
