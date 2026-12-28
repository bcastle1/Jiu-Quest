import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';

export default function GripPlayer({ grip }) {
  const videoRef = useRef(null);
  const toggleRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const source = `/assets/grips/${grip.id}`;
  const description = `${grip.name} close-up. ${grip.tip}`;

  useEffect(() => {
    const video = videoRef.current;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    // The selector follows the viewer in tab order, and on phones it can be
    // an entire screen below it. Bring the hand motion and controls into view.
    toggleRef.current.focus({ preventScroll: true });
    video.parentElement.scrollIntoView({ block: 'nearest' });
    if (!motion.matches) video.play().catch(() => {});
    const pauseIfReduced = () => { if (motion.matches) video.pause(); };
    motion.addEventListener('change', pauseIfReduced);
    return () => {
      motion.removeEventListener('change', pauseIfReduced);
      video.pause();
    };
  }, []);

  function play(restart = false) {
    const video = videoRef.current;
    if (restart) video.currentTime = 0;
    video.play().catch(() => {});
  }

  function scrub(event) {
    const video = videoRef.current;
    video.pause();
    video.currentTime = event.target.valueAsNumber;
    setTime(video.currentTime);
  }

  function changeSpeed() {
    videoRef.current.playbackRate = slow ? 1 : 0.5;
    setSlow(!slow);
  }

  return (
    <div className="grip-player">
      {failed ? (
        <>
          <img src={`${source}.webp`} alt={description} />
          <p role="status">Animation unavailable. Showing the finished grip.</p>
        </>
      ) : (
        <>
          <video ref={videoRef} src={`${source}.mp4`} poster={`${source}.webp`} aria-label={description}
            muted playsInline loop preload="metadata" onError={() => setFailed(true)}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} />
          <div className="grip-playback" role="group" aria-label={`${grip.name} playback`}>
            <button ref={toggleRef} type="button" aria-label={playing ? 'Pause grip' : 'Play grip'}
              onClick={() => playing ? videoRef.current.pause() : play()}>
              {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
            </button>
            <button type="button" aria-label="Replay grip" onClick={() => play(true)}>
              <RotateCcw size={17} aria-hidden="true" />
            </button>
            <input aria-label="Review grip" type="range" min="0" max={duration} step="0.01"
              disabled={!duration} value={time} onChange={scrub}
              aria-valuetext={`${time.toFixed(2)} of ${duration.toFixed(2)} seconds`} />
            <button type="button" aria-label="Half speed" aria-pressed={slow} onClick={changeSpeed}>
              0.5×
            </button>
          </div>
        </>
      )}
    </div>
  );
}
