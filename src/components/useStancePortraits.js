import { useEffect, useState } from 'react';
import { UNREAL_STANCES } from '../unreal/stances.js';

// The selected card and the menu share one set of stills. Changing stance
// reuses them. Changing the wardrobe cancels the previous render.
export function useStancePortraits(look) {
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
