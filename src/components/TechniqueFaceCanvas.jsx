import { useEffect, useRef } from 'react';
import { loadClipSkin, studySkinTransform } from '../unreal/clipSkin.js';
import { skinToneTransform } from '../unreal/athleteSkin.js';
import { clipFrameAt } from '../unreal/clipPlayback.js';
import { loadClipBody, paintClipBody } from '../unreal/clipBody.js';
import { loadClipFace, paintClipFace } from '../unreal/clipFace.js';
import { paintLegHookBelts } from '../unreal/legHookBelt.js';
import { loadFilmBelts } from '../unreal/filmBelts.js';
import { loadFilmCrowns } from '../unreal/filmCrowns.js';

// Composite the selected head and fitted bodies onto the exact decoded source frame.
// The HTML video continues to own timing, sound, playback controls and seeking.
export default function TechniqueFaceCanvas({ face, whiteTone, blueTone, facialHair, whiteFit, blueFit, track, clip, videoRef, castKey, onSettled, player, rival, recolor, shaved }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    const legHook = track.name === 'leg-hook';
    const ctx = canvas?.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx || !video) { onSettled(castKey); return; }
    const controller = new AbortController();
    let paintBelts, paintCrowns;
    let active = true, frameRequest = 0, animationRequest = 0, art, body, skin, poster, loaded = false, settled = false, lastPresented;
    let usePoster = video.paused && video.currentTime === 0 && !video.ended;

    function draw(presentedFrame) {
      if (!active || !loaded) return;
      const source = usePoster && poster ? poster : video;
      if (source === video && (video.readyState < 2 || video.seeking)) return;
      const index = source === poster ? (body?.posterFrame ?? art?.track.posterFrame ?? clip.posterFrame ?? 0) : (presentedFrame ?? clipFrameAt(clip, video.currentTime));
      lastPresented = index;
      const fitted = body?.(index, source === poster);
      // The first poster can wait for its complete fit. Playback and seeking
      // must show the current video, head and available role patches while a
      // new sheet decodes, including when the user pauses on that frame.
      if (fitted && !fitted.ready && (!settled || source === poster)) return;
      const patches = fitted?.patches ?? [];
      ctx.drawImage(source, 0, 0, clip.width, clip.height);
      paintClipBody(ctx, patches);
      skin?.(ctx, index);
      paintCrowns?.(ctx, index);
      if (art) paintClipFace(ctx, art, index, patches,skin);
      if (legHook) paintLegHookBelts(ctx, index, player, rival);
      else paintBelts?.(ctx, index);
      canvas.dataset.frame = String(index);
      canvas.dataset.bodyFit = fitted && !fitted.ready ? 'pending' : 'ready';
      canvas.hidden = false;
      if (!settled) { settled = true; onSettled(castKey); }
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
    // Studies have their own registered scalp layers. Only the older
    // clips use the separate portrait and garment plates.
    const roles = clip.skinTrack ? [] : [...(whiteFit ? ['white'] : []), ...(blueFit ? ['blue'] : [])];
    const skinA = clip.skinTrack ? studySkinTransform('original', whiteTone) : skinToneTransform({ athleteSkinTone: whiteTone });
    const skinB = clip.skinTrack ? studySkinTransform('tuya', blueTone) : skinToneTransform({ athleteSkinTone: blueTone });
    Promise.all([
      face && !clip.skinTrack ? loadClipFace(face, track, facialHair, whiteTone).catch(() => null) : null,
      loadClipBody(track, roles, () => { if (video.paused) draw(lastPresented); }).catch(() => null),
      clip.skinTrack && !recolor ? null : loadClipSkin(track, clip, [skinA, skinB, skinA]).catch(() => null),
      still.decode().then(() => still).catch(() => null),
      legHook ? null : loadFilmBelts(clip, player, rival, controller.signal, track.name).catch(() => null),
      shaved ? loadFilmCrowns(clip, shaved, [skinA, skinB], controller.signal).catch(() => null) : null,
    ]).then(([head, fitted, pigment, image, belts, crowns]) => {
      if (!active) return;
      if (!head && !fitted && !pigment && !legHook && !belts && !crowns) { onSettled(castKey); return; }
      paintBelts = belts;
      paintCrowns = crowns;
      art = head;
      body = fitted;
      skin = pigment;
      loaded = true;
      poster = image;
      draw();
      // The registered flat face is already playable. Upgrade a paused frame
      // immediately, or use the optional atlas on the next presented frame.
      art?.angledReady.then(angled => {
        if (!active || !angled || art.angled === angled) return;
        art.angled = angled;
        if (video.paused) draw();
      });
    }).catch(() => { if (active) { canvas.hidden = true; onSettled(castKey); } });
    return () => {
      active = false;
      controller.abort();
      canvas.hidden = true;
      if (frameRequest) video.cancelVideoFrameCallback?.(frameRequest);
      cancelAnimationFrame(animationRequest);
      for (const [type, handler] of Object.entries(events)) video.removeEventListener(type, handler);
    };
  }, [face, whiteTone, blueTone, facialHair, whiteFit, blueFit, track, clip, videoRef, castKey, onSettled, recolor, shaved,
    player.belt, player.stripes, rival.belt, rival.stripes]);
  return <canvas ref={canvasRef} className="technique-face-canvas" data-face={face} width={clip.width} height={clip.height} hidden aria-hidden="true" />;
}
