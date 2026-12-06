import { useEffect, useRef } from 'react';
import { clipFrameAt } from '../unreal/clipPlayback.js';
import { loadClipFace, paintClipFace } from '../unreal/clipFace.js';

// Composite the photographed head onto the exact decoded source frame.
// The HTML video continues to own timing, sound, playback controls and seeking.
export default function TechniqueFaceCanvas({ face, track, clip, videoRef, castKey, onSettled }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    if (!ctx || !video) { onSettled(castKey); return; }
    let active = true, frameRequest = 0, animationRequest = 0, art, poster;
    let usePoster = video.paused && video.currentTime === 0 && !video.ended;

    function draw(presentedFrame) {
      if (!active || !art) return;
      const source = usePoster && poster ? poster : video;
      if (source === video && (video.readyState < 2 || video.seeking)) return;
      const index = source === poster ? (art.track.posterFrame ?? clip.posterFrame ?? 0) : (presentedFrame ?? clipFrameAt(clip, video.currentTime));
      ctx.drawImage(source, 0, 0, clip.width, clip.height);
      paintClipFace(ctx, art, index);
      canvas.dataset.frame = String(index);
      canvas.hidden = false;
    }
    function presented(_, meta) {
      if (!active) return;
      if (!video.paused || video.currentTime > 0) usePoster = false;
      // A presentation timestamp locates an actual frame boundary. The browser
      // rounds it to microseconds, so 0.033333 seconds at 30 fps is frame 1.
      const frame = Math.max(0, Math.min(clip.frames - 1, Math.round(meta.mediaTime * clip.fps)));
      draw(frame);
      frameRequest = video.requestVideoFrameCallback(presented);
    }
    function fallbackTick() {
      draw();
      if (!video.paused && active) animationRequest = requestAnimationFrame(fallbackTick);
    }
    function play() {
      usePoster = false;
      if (!video.requestVideoFrameCallback) {
        cancelAnimationFrame(animationRequest);
        fallbackTick();
      }
    }
    function seeked() { usePoster = false; draw(); }
    function refresh() { draw(); }
    const events = { playing: play, loadeddata: refresh, seeked, pause: refresh, ended: refresh };
    for (const [type, handler] of Object.entries(events)) video.addEventListener(type, handler);
    if (video.requestVideoFrameCallback) frameRequest = video.requestVideoFrameCallback(presented);
    else if (!video.paused) play();
    const still = new Image();
    still.src = video.poster;
    Promise.all([loadClipFace(face, track), still.decode().then(() => still).catch(() => null)]).then(([loaded, image]) => {
      if (!active) return;
      art = loaded;
      poster = image;
      draw();
      onSettled(castKey);
      // The registered flat face is already playable. Upgrade a paused frame
      // immediately, or use the optional atlas on the next presented frame.
      art.angledReady.then(angled => {
        if (!active || !angled || art.angled === angled) return;
        art.angled = angled;
        if (video.paused) draw();
      });
    }).catch(() => { if (active) { canvas.hidden = true; onSettled(castKey); } });
    return () => {
      active = false;
      canvas.hidden = true;
      if (frameRequest) video.cancelVideoFrameCallback?.(frameRequest);
      cancelAnimationFrame(animationRequest);
      for (const [type, handler] of Object.entries(events)) video.removeEventListener(type, handler);
    };
  }, [face, track, clip, videoRef, castKey, onSettled]);
  return <canvas ref={canvasRef} className="technique-face-canvas" data-face={face} width={clip.width} height={clip.height} hidden aria-hidden="true" />;
}
