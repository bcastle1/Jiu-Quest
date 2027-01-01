import { useEffect, useId, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, Scan } from 'lucide-react';
import { createOpeningScene } from '../animation/openingOrbitScene.js';
import { studyPair } from '../unreal/studyCast.js';
import './OpeningOrbitView.css';

export default function OpeningOrbitView({ performerSide = 'fighter', fighter, opponent, onUnavailable, onLoadingChange, onProgress }) {
  const [look, rivalLook] = studyPair(fighter, opponent);
  const canvasRef = useRef(null);
  const scene = useRef(null);
  const failure = useRef(onUnavailable);
  const helpId = useId();
  const [playback, setPlayback] = useState('loading');
  useEffect(() => { failure.current = onUnavailable; }, [onUnavailable]);

  useEffect(() => {
    setPlayback('loading');
    function unavailable() {
      setPlayback('error');
      failure.current?.();
    }
    try {
      scene.current = createOpeningScene(canvasRef.current, performerSide, setPlayback, unavailable, [look, rivalLook], onProgress);
    } catch {
      unavailable();
    }
    return () => {
      scene.current?.dispose();
      scene.current = null;
    };
  }, [performerSide, look, rivalLook, onProgress]);

  const loading = playback === 'loading';
  useEffect(() => { onLoadingChange?.(loading); }, [loading, onLoadingChange]);
  const unavailable = playback === 'error';
  const playing = playback === 'playing';
  const ended = playback === 'ended';
  const ActionIcon = playing ? Pause : ended ? RotateCcw : Play;
  const actionText = playing ? 'Pause opening' : ended ? 'Replay opening' : 'Play opening';

  return (
    <div className="opening-orbit" data-performer={performerSide} data-face={look.split('.')[0]} data-playback={playback}>
      <div className="opening-orbit-viewport">
        <canvas
          ref={canvasRef} tabIndex={0} role="application" aria-label="Rotate the 3D opening view"
          aria-describedby={helpId}
          onKeyDown={(event) => {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            if (scene.current?.handleKey(event.key)) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        />
        {(loading || unavailable) && (
          <span className="opening-orbit-status" role="status">
            {loading ? 'Loading 3D view…' : '3D view unavailable'}
          </span>
        )}
      </div>
      <div className="opening-orbit-controls">
        <button type="button" disabled={loading || unavailable} onClick={() => scene.current?.togglePlayback()}>
          <ActionIcon size={16} aria-hidden="true" /> {actionText}
        </button>
        <button type="button" disabled={loading || unavailable} onClick={() => scene.current?.resetView()}>
          <Scan size={16} aria-hidden="true" /> Reset view
        </button>
        <small id={helpId}>Drag or use arrow keys to rotate. Pinch, scroll or use + and − to zoom.</small>
      </div>
    </div>
  );
}
