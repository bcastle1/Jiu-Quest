import { useEffect, useState } from 'react';
import { UNREAL_STANCES } from '../unreal/stances.js';
import { studyLook } from '../unreal/studyCast.js';

// Keep a small number of finished portraits for reopening the menu.
// Each mounted card owns and revokes its own URL.
const recentPortraits = new Map();
let portraitQueue = Promise.resolve();

// Profile, Arena and Admin use the same appearance key. Changing stance reuses
// the five stills, while changing the wardrobe cancels the previous render.
export function useStancePortraits(fighter, rank, side = 'fighter', onlyId) {
  const look = fighter && studyLook(fighter, side, rank);
  const key = onlyId ? `${look}:${onlyId}` : look;
  const [ready, setReady] = useState(null);
  useEffect(() => {
    setReady(null);
    if (!look || typeof WebGL2RenderingContext === 'undefined' || typeof DecompressionStream === 'undefined') return;
    const controller = new AbortController();
    const { signal } = controller;
    const pictures = {};
    function show(frames) {
      for (const { stance, id } of UNREAL_STANCES) {
        if (frames[id]) pictures[stance] = URL.createObjectURL(frames[id]);
      }
      setReady({ key, pictures });
    }
    async function render() {
      try {
        if (signal.aborted) return;
        if (onlyId && recentPortraits.has(key)) return show(recentPortraits.get(key));
        const { renderStancePortraits } = await import('../unreal/studyPlayer.js');
        if (signal.aborted) return;
        const frames = await renderStancePortraits(look, signal, onlyId);
        if (signal.aborted) return;
        if (onlyId) {
          recentPortraits.set(key, frames);
          if (recentPortraits.size > 16) recentPortraits.delete(recentPortraits.keys().next().value);
        }
        show(frames);
      } catch {
        // The ranked stance artwork stays usable without the 3D assets or GPU.
      } finally {
        controller.abort();
      }
    }
    let timer;
    if (onlyId && recentPortraits.has(key)) show(recentPortraits.get(key));
    else timer = setTimeout(() => {
      // Leave GPU contexts available for the active match on phones.
      if (onlyId) portraitQueue = portraitQueue.then(render);
      else render();
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
      Object.values(pictures).forEach(url => URL.revokeObjectURL(url));
    };
  }, [look, onlyId, key]);
  return ready && ready.key === key ? ready.pictures : null;
}
