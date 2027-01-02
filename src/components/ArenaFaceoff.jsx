import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

const poster = "/assets/home/faceoff-poster.webp";
const description = "Two JiuQuest athletes face one another before their Academy match.";

export default function ArenaFaceoff() {
  const videoRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!motion.matches) video.play().catch(() => {});
    const pauseForReducedMotion = () => { if (motion.matches) video.pause(); };
    motion.addEventListener("change", pauseForReducedMotion);
    return () => motion.removeEventListener("change", pauseForReducedMotion);
  }, []);

  function togglePlayback() {
    const video = videoRef.current;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  return (
    <div className="arena-preview arena-faceoff">
      {failed ? <img src={poster} alt={description} /> : (
        <>
          <video ref={videoRef} src="/assets/home/faceoff.mp4" poster={poster} aria-label={description}
            muted playsInline loop preload="none" onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)} onError={() => setFailed(true)} />
          <button type="button" className="faceoff-playback" onClick={togglePlayback}
            aria-label={playing ? "Pause faceoff" : "Play faceoff"}>
            {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
          </button>
        </>
      )}
    </div>
  );
}
