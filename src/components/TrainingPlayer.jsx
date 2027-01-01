import { useEffect, useRef, useState } from 'react';
import { Maximize, Maximize2, Minimize, Minimize2 } from 'lucide-react';

// Keep the video, its fighter canvases and the controls together in every view.
export default function TrainingPlayer({ title, heading, children }) {
  const player = useRef(null);
  const fullButton = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [fullscreen, setFullscreen] = useState(null);

  useEffect(() => {
    const changed = () => {
      if (document.fullscreenElement === player.current) setFullscreen('native');
      else setFullscreen(null);
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  // Some phones only support native full screen for a bare video, which
  // would leave the personalized fighters behind. Fill the page there.
  useEffect(() => {
    if (!fullscreen) return;
    const others = [];
    for (let node = player.current; node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling !== node && !sibling.inert) {
          sibling.inert = true;
          others.push(sibling);
        }
      }
    }
    fullButton.current.focus({ preventScroll: true });
    return () => {
      for (const sibling of others) sibling.inert = false;
      fullButton.current?.focus({ preventScroll: true });
    };
  }, [fullscreen]);

  async function toggleFullscreen() {
    if (fullscreen === 'page') return setFullscreen(null);
    if (document.fullscreenElement === player.current) return document.exitFullscreen();
    try {
      if (document.fullscreenEnabled) return await player.current.requestFullscreen();
    } catch {
      // The browser declined the request. Use the same in-page view.
    }
    setFullscreen('page');
  }

  const SizeIcon = expanded ? Minimize2 : Maximize2;
  const FullIcon = fullscreen ? Minimize : Maximize;
  return (
    <div ref={player} className="training-animation-card" data-size={fullscreen ? 'fullscreen' : expanded ? 'expanded' : 'compact'}
      role={fullscreen ? 'dialog' : undefined} aria-modal={fullscreen ? true : undefined} aria-label={fullscreen ? title : undefined}
      onKeyDown={event => {
        if (event.key === 'Escape' && fullscreen === 'page' && !event.target.closest('dialog')) setFullscreen(null);
      }}>
      <div className="training-animation-head">
        {fullscreen ? <strong>{title}</strong> : heading}
        <div className="training-player-actions" role="group" aria-label="Player size">
          {!fullscreen && <button type="button" onClick={() => setExpanded(value => !value)}>
            <SizeIcon size={17} aria-hidden="true" />{expanded ? 'Compact' : 'Expand'}
          </button>}
          <button type="button" ref={fullButton} onClick={toggleFullscreen}>
            <FullIcon size={17} aria-hidden="true" />{fullscreen ? 'Exit full screen' : 'Full screen'}
          </button>
        </div>
      </div>
      {children}
    </div>
  );
}
