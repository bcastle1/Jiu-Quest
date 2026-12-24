import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Trophy, Volume2, VolumeX } from 'lucide-react';
import { playVictoryCall } from '../audio/victoryAnnouncer.js';
import { victoryCall } from '../arena/victoryCall.js';
import { studyLook } from '../unreal/studyCast.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import '../game/arenaVictory.css';

const announcerKey = 'jiuquest:announcer';
function announcerOn() {
  try { return localStorage.getItem(announcerKey) !== 'off'; }
  catch { return true; }
}

function Confetti() {
  return <div className="victory-confetti" aria-hidden="true">
    {Array.from({ length: 42 }, (_, i) => <i key={i} style={{
      left: (i * 37 % 101) + '%', top: (i * 29 % 99) + '%',
      '--drift': (i % 2 ? 1 : -1) * (6 + i % 12) + 'cqw',
      '--delay': (i % 10) * 0.1 + 's', '--angle': (i * 59 % 180) + 'deg',
    }} />)}
  </div>;
}

export default function ArenaVictory({ athlete, belt, side, name, technique, moveId, autoPlay }) {
  const { winner, text, src, useDevice } = victoryCall({ name, side, moveId, technique });
  const look = studyLook(athlete, side);
  const canvas = useRef(null);
  const audio = useRef(null);
  const [replay, setReplay] = useState(0);
  const [status, setStatus] = useState('loading');
  const [voice, setVoice] = useState(announcerOn);
  const [blocked, setBlocked] = useState(false);
  const [voiceRequest, setVoiceRequest] = useState(0);
  const animate = autoPlay || replay > 0;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const surface = canvas.current;
    if (!surface) return;
    const portrait = () => {
      if (signal.aborted) return;
      controller.abort();
      setStatus('portrait');
    };
    const timer = setTimeout(portrait, 10000);
    surface.addEventListener('webglcontextlost', portrait, { signal });
    import('../unreal/studyPlayer.js').then(async ({ mountVictory }) => {
      if (signal.aborted) return;
      await mountVictory({
        canvas: surface, look, signal, reducedMotion: !animate,
        done: () => { if (!signal.aborted) setStatus('held'); },
      });
      clearTimeout(timer);
      if (!signal.aborted && animate) setStatus('playing');
    }).catch(portrait);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [look, animate, replay]);

  const ready = status !== 'loading';
  useEffect(() => {
    if (!ready || !voice || (!animate && !voiceRequest)) return;
    return playVictoryCall(audio.current, text, useDevice, () => setBlocked(true));
  }, [ready, voice, animate, replay, voiceRequest, text, useDevice, src]);

  function toggleVoice() {
    const enabled = !voice || blocked;
    setVoice(enabled);
    setBlocked(false);
    try { localStorage.setItem(announcerKey, enabled ? 'on' : 'off'); }
    catch { /* The control still works for this match. */ }
    if (enabled) setVoiceRequest(count => count + 1);
  }

  return (
    <section className="arena-victory" data-winner={side} data-state={status} data-announcement={text} aria-label={text}>
      <div className="victory-scene" data-motion={animate && ready}>
        <Confetti key={replay} />
        <div className="victory-cast" aria-hidden="true">
          {status === 'portrait'
            ? <UnrealAthlete fighter={athlete} belt={belt} transparent handsOnHips />
            : <canvas key={look + replay} ref={canvas} data-face={look.split('.')[0]} />}
        </div>
        <div className="victory-copy">
          <div className="victory-medal"><Trophy size={30} aria-hidden="true" strokeWidth={1.8} /></div>
          <h2><span className="victory-name" dir="auto">{winner}</span> <strong>Wins!</strong></h2>
          <div className="victory-method">By submission</div>
          <div className="victory-technique">{technique}</div>
          <div className="victory-controls">
            <button type="button" onClick={() => {
              setStatus('loading');
              setReplay(count => count + 1);
              setBlocked(false);
            }} disabled={!ready}><RotateCcw size={15} aria-hidden="true" />Replay celebration</button>
            <button type="button" onClick={toggleVoice} aria-label="Victory announcer" aria-pressed={voice && !blocked}
              title={voice && !blocked ? 'Mute victory announcer' : 'Hear victory announcement'}>
              {voice && !blocked ? <Volume2 size={17} /> : <VolumeX size={17} />}
            </button>
            <audio ref={audio} preload="none" src={src} />
          </div>
        </div>
      </div>
    </section>
  );
}
