import { useEffect, useState } from 'react';
import { UNREAL_STANCES } from '../unreal/stances.js';
import { studyLook } from '../unreal/studyCast.js';

// Profile and Arena use the same appearance key. Changing stance reuses
// the five stills, while changing the wardrobe cancels the previous render.
export function useStancePortraits(fighter, rank) {
  const look = fighter && studyLook(fighter, 'fighter', rank);
  const [ready, setReady] = useState(null);
  useEffect(() => {
    if (!look || typeof WebGL2RenderingContext === 'undefined' || typeof DecompressionStream === 'undefined') return;
    setReady(null);
    const controller = new AbortController();
    const { signal } = controller;
    const pictures = {};
    const timer = setTimeout(async () => {
      try {
        const { renderStancePortraits } = await import('../unreal/studyPlayer.js');
        if (signal.aborted) return;
        const frames = await renderStancePortraits(look, signal);
        if (signal.aborted) return;
        for (const { stance, id } of UNREAL_STANCES) {
          pictures[stance] = URL.createObjectURL(frames[id]);
        }
        setReady({ look, pictures });
      } catch {
        // The ranked stance artwork stays usable without the 3D assets or GPU.
      } finally {
        controller.abort();
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
      Object.values(pictures).forEach(url => URL.revokeObjectURL(url));
    };
  }, [look]);
  return ready && ready.look === look ? ready.pictures : null;
}
