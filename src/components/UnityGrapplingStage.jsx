import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, LoaderCircle, Maximize2, Minimize2, Pause, Play, RotateCcw } from 'lucide-react';
import { createUnityBridge, snapshotFallbackUrl, toUnityAthlete, UNITY_CAMERAS, UNITY_DEFAULT_CAMERA, UNITY_EVENT, UNITY_SPEEDS } from '../unity/bridge.js';
import { createUnityCanvas, createUnityPlayer } from '../unity/loader.js';
import { createUnityLoadState } from '../unity/loadState.js';
import { animationCastPath, selectedAnimationFace } from '../unreal/animationCast.js';
import { classicFacialHair } from '../unreal/facialHair.js';
import { unityCastAppearance } from '../unreal/animationAppearance.js';
import './UnityGrapplingStage.css';

let nextInstance = 0;

export default function UnityGrapplingStage({ moveId, moveLabel, performerSide = 'fighter', fighter, opponent, fighterBelt, opponentBelt, signal = '', fallback = null, fallbackLabel = 'Settled position snapshot', unavailableReason, compact = false }) {
  const id = useId();
  const stageRef = useRef(null);
  const viewportRef = useRef(null);
  const canvasHostRef = useRef(null);
  const canvasRef = useRef(null);
  const bridgeRef = useRef(null);
  const loadStateRef = useRef(null);
  const sceneRef = useRef(null);
  const compactViewportRef = useRef(typeof window !== 'undefined' && window.innerWidth < 640);
  const [attempt, setAttempt] = useState(0);
  const [snapshotMode, setSnapshotMode] = useState(() => new URLSearchParams(window.location.search).get('engine') === 'snapshot');
  const [status, setStatus] = useState({ phase: 'loading', loaded: 0, message: '' });
  const [playback, setPlayback] = useState({ playing: false, progress: 0 });
  const [speed, setSpeed] = useState(1);
  const [selectedCamera, setCamera] = useState(null);
  const camera = selectedCamera ?? (moveId === 'rear_naked_choke' ? 'front' : UNITY_DEFAULT_CAMERA);
  const [fullScreenAvailable, setFullScreenAvailable] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [stageMessage, setStageMessage] = useState('');
  const [reducedMotion, setReducedMotion] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const face = selectedAnimationFace(fighter);
  const whiteHair = classicFacialHair(fighter), blueHair = classicFacialHair(opponent);
  const cast = animationCastPath(face, performerSide, selectedAnimationFace(opponent), whiteHair || blueHair);
  const scene = {
    moveId, performerSide,
    fighter: toUnityAthlete(unityCastAppearance(fighter,true), fighterBelt),
    opponent: toUnityAthlete(unityCastAppearance(opponent,false), opponentBelt),
  };
  const sceneKey = JSON.stringify(scene);
  sceneRef.current = { ...scene, speed, camera, compactViewport: compactViewportRef.current };
  const supported = Boolean(moveId) && !snapshotMode;
  const name = moveLabel || 'Technique preview';
  const canvasLabel = `${name}. ${performerSide === 'opponent' ? opponent?.name : fighter?.name} performs the technique. Use the playback controls below.`;

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const change = () => { setReducedMotion(Boolean(query?.matches)); if (query?.matches) bridgeRef.current?.command('pause'); };
    query?.addEventListener('change', change);
    return () => query?.removeEventListener('change', change);
  }, []);

  useLayoutEffect(() => {
    if (!supported) return undefined;
    const canvas = createUnityCanvas(canvasHostRef.current, canvasLabel);
    canvasRef.current = canvas;
    const controller = new AbortController();
    const instanceId = `jiuquest-${++nextInstance}-${Date.now()}`;
    let player;
    let runtimeReady = false;
    const loadState = createUnityLoadState({ onChange: setStatus, onInitialTimeout: () => {
      // Aborting fetch is safe. An in-flight Unity factory is not forcibly freed;
      // the loader retains its lease until that factory returns and Quit finishes.
      controller.abort();
      bridge.dispose();
      // The same initial deadline also covers the first scene after factory
      // completion. Release an existing instance; unresolved factories still
      // keep their loader lease until they return and can be disposed safely.
      player?.dispose().catch(() => {});
    } });
    loadStateRef.current = loadState;
    const bridge = createUnityBridge({ instanceId, onEvent: (event) => {
      if (event.type === 'error') { loadState.fail(event.message || 'The Unity move could not load.'); return; }
      if (event.type === 'ready') {
        runtimeReady = true;
        loadState.ready();
        if (document.hidden) bridge.setScene(sceneRef.current, false);
      }
      if (event.type === 'state' || event.type === 'completed') {
        if (!loadState.settled()) return;
        setPlayback((current) => ({ progress: event.progress ?? current.progress, playing: event.type !== 'completed' && event.playing === true }));
      }
    } });
    bridgeRef.current = bridge;
    const receive = (event) => bridge.receive(event.detail);
    const visibility = () => {
      if (document.hidden && runtimeReady) bridge.command('pause');
    };
    window.addEventListener(UNITY_EVENT, receive);
    document.addEventListener('visibilitychange', visibility);
    loadState.startPlayerLoad();
    setPlayback({ playing: false, progress: 0 });
    bridge.setScene(sceneRef.current, !document.hidden && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    createUnityPlayer(canvas, {
      cast, facialHair:[whiteHair,blueHair], initialMove: sceneRef.current.moveId,
      signal: controller.signal,
      onProgress: loadState.progress,
      onError: loadState.fail,
    }).then((created) => {
      player = created;
      if (controller.signal.aborted) return player.dispose();
      loadState.playerCreated();
      bridge.attach((...args) => player.instance.SendMessage(...args));
      return undefined;
    }).catch((error) => { if (error?.name !== 'AbortError') loadState.fail(error); });
    return () => {
      // Layout cleanup runs before React removes the host. Abort transfers an
      // in-flight runtime's imperatively owned canvas to its retained host.
      controller.abort();
      if (canvasRef.current === canvas) canvasRef.current = null;
      loadState.dispose();
      if (loadStateRef.current === loadState) loadStateRef.current = null;
      window.removeEventListener(UNITY_EVENT, receive);
      document.removeEventListener('visibilitychange', visibility);
      bridge.dispose();
      if (bridgeRef.current === bridge) bridgeRef.current = null;
      player?.dispose().catch(() => {});
    };
  }, [supported, attempt, cast, whiteHair, blueHair]);

  useEffect(() => { canvasRef.current?.setAttribute('aria-label', canvasLabel); }, [canvasLabel, supported]);

  useEffect(() => {
    if (!supported) return;
    setPlayback({ playing: false, progress: 0 });
    loadStateRef.current?.requestScene();
    bridgeRef.current?.setScene(sceneRef.current, !document.hidden && !reducedMotion);
  }, [sceneKey, signal, reducedMotion, supported]);

  useEffect(() => {
    if (!supported || !viewportRef.current) return undefined;
    const viewport = viewportRef.current;
    const resize = () => {
      const compactViewport = viewport.getBoundingClientRect().width < 640;
      if (compactViewport === compactViewportRef.current) return;
      compactViewportRef.current = compactViewport;
      sceneRef.current = { ...sceneRef.current, compactViewport };
      bridgeRef.current?.command('setViewport', { compactViewport });
    };
    resize();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(viewport);
    window.addEventListener('resize', resize);
    return () => { observer?.disconnect(); window.removeEventListener('resize', resize); };
  }, [supported]);

  useEffect(() => {
    setFullScreenAvailable(Boolean(document.fullscreenEnabled && stageRef.current?.requestFullscreen));
    const changed = () => setFullScreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, [supported]);

  const toggleFullScreen = async () => {
    try {
      setStageMessage('');
      if (document.fullscreenElement === stageRef.current) await document.exitFullscreen();
      else await stageRef.current?.requestFullscreen();
    } catch { setStageMessage('Full screen is unavailable in this browser. You can still use all playback controls below.'); }
  };

  const send = (type, values) => bridgeRef.current?.command(type, values);
  const ready = supported && status.phase === 'ready';
  const replay = () => { setPlayback({ progress: 0, playing: false }); loadStateRef.current?.requestScene(); bridgeRef.current?.setScene(sceneRef.current, true); };
  const useSnapshots = () => {
    window.history.replaceState(window.history.state, '', snapshotFallbackUrl(window.location.href));
    setSnapshotMode(true);
  };

  if (snapshotMode) return <section className="unity-snapshot-fallback" aria-label="Position snapshot view"><p>Position snapshot · the Unity player is turned off for this visit.</p>{fallback}</section>;

  if (!supported) return <section className="unity-unavailable" aria-label="Unity preview unavailable">
    <p><AlertCircle size={16} aria-hidden="true" />{unavailableReason || 'This technique does not have a matching Unity animation yet.'}</p>
    <small>{fallbackLabel} · no animated technique is being substituted.</small>
    {fallback}
  </section>;

  return <section ref={stageRef} className={`unity-stage ${compact ? 'compact' : ''}`} data-engine="unity" data-face={face || undefined} data-unity-status={status.phase} aria-labelledby={`${id}-title`}>
    <div className="unity-stage-heading"><div><span className="unity-eyebrow">MOVEMENT STUDY</span><h3 id={`${id}-title`}>{name}</h3></div><div className="unity-stage-heading-actions"><span className="unity-draft">Draft choreography</span>{fullScreenAvailable && <button type="button" className="unity-fullscreen" onClick={toggleFullScreen} aria-label={fullScreen ? 'Exit full screen' : 'Enter full screen'} title={fullScreen ? 'Exit full screen' : 'Enter full screen'}>{fullScreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}</button>}</div></div>
    <div ref={viewportRef} className={`unity-viewport ${ready ? 'is-ready' : ''} ${camera === 'orbit' ? 'is-orbit' : ''}`}>
      <div ref={canvasHostRef} className="unity-canvas-host" />
      {!ready && <div className="unity-load-state" role="status" aria-live="polite">
        {status.phase === 'error' ? <><AlertCircle size={27} /><strong>Unity preview unavailable</strong><p>{status.message}</p><button type="button" onClick={() => status.reloadRequired ? window.location.reload() : setAttempt((current) => current + 1)}><RotateCcw size={16} />{status.reloadRequired ? 'Reload preview' : 'Retry Unity player'}</button>{fallback && <button type="button" className="unity-fallback-action" onClick={useSnapshots}>Use position snapshots</button>}</> : <><LoaderCircle className="snapshot-spinner" size={26} /><strong>{status.phase === 'loading-move' ? 'Preparing the animated move' : status.loaded >= 1 ? 'Starting the 3D scene' : 'Loading the Unity player'}</strong><progress value={status.loaded} max="1" aria-label="Unity player download" /><span>{Math.round(status.loaded * 100)}% · first load may take a moment</span></>}
      </div>}
      {ready && <div className="unity-athletes" aria-label="Athletes"><span><i style={{ background: fighter?.giTop }} />{fighter?.name}</span><span><i style={{ background: opponent?.giTop }} />{opponent?.name}</span></div>}
      {ready && camera === 'orbit' && <span className="unity-orbit-hint">Drag to rotate · choose a view below to reset</span>}
    </div>
    <div className="unity-controls">
      <div className="unity-transport">
        <button type="button" className="unity-play" disabled={!ready} onClick={() => playback.progress >= 1 ? replay() : send(playback.playing ? 'pause' : 'resume')} aria-label={playback.playing ? 'Pause animation' : 'Play animation'}>{playback.playing ? <Pause size={17} /> : <Play size={17} />}{playback.playing ? 'Pause' : 'Play'}</button>
        <button type="button" disabled={!ready} onClick={replay}><RotateCcw size={16} />Replay</button>
        <label htmlFor={`${id}-speed`}>Speed<select id={`${id}-speed`} disabled={!ready} value={speed} onChange={(event) => { const value = Number(event.target.value); setSpeed(value); send('setSpeed', { speed: value }); }}>{UNITY_SPEEDS.map((value) => <option key={value} value={value}>{value === 1 ? '1× normal' : `${value}× slow motion`}</option>)}</select></label>
      </div>
      <label className="unity-scrubber" htmlFor={`${id}-progress`}><span>Review movement</span><input id={`${id}-progress`} aria-label="Review movement" type="range" min="0" max="1000" value={Math.round(playback.progress * 1000)} disabled={!ready} aria-valuetext={`${Math.round(playback.progress * 100)} percent`} onChange={(event) => { const progress = Number(event.target.value) / 1000; setPlayback({ playing: false, progress }); send('seek', { progress }); }} /><output>{Math.round(playback.progress * 100)}%</output></label>
      <div className="unity-camera-controls"><span><Camera size={14} aria-hidden="true" />View</span><div role="group" aria-label="Camera view">{UNITY_CAMERAS.map((value) => <button key={value} type="button" disabled={!ready} aria-pressed={camera === value} onClick={() => { setCamera(value); send('setCamera', { camera: value }); }}>{value === 'orbit' ? 'Free rotate' : value === 'focus' ? 'Close-up' : value[0].toUpperCase() + value.slice(1)}</button>)}</div></div>
    </div>
    {stageMessage && <p className="unity-stage-message" role="status">{stageMessage}</p>}
    <p className="unity-scene-note">Animated visual reference. Choreography is a prototype and has not been coach-reviewed.{reducedMotion ? ' Reduced motion is on; press Play when ready.' : ''} Playback does not award points or training repetitions.</p>
    {status.phase === 'error' && fallback && <div className="unity-snapshot-fallback"><p>{fallbackLabel} · Unity did not load</p>{fallback}</div>}
  </section>;
}
