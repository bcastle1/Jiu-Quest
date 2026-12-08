import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';

export default function OpeningOrbitDialog({ performerSide, face, rivalFace, whiteTone, blueTone, facialHair, rivalFacialHair, triggerRef, onDismiss }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const [Viewer, setViewer] = useState(null);
  const [failed, setFailed] = useState(false);
  const unavailable = useCallback(() => setFailed(true), []);

  useEffect(() => {
    const dialog = dialogRef.current;
    let active = true;
    dialog.showModal();
    import('./OpeningOrbitView.jsx').then(({ default: View }) => {
      if (active) setViewer(() => View);
    }).catch(() => {
      if (active) unavailable();
    });
    return () => {
      active = false;
      dialog.close();
      triggerRef.current?.focus({ preventScroll: true });
    };
  }, [triggerRef, unavailable]);

  return (
    <dialog className="opening-orbit-dialog" ref={dialogRef} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}>
      <header className="opening-orbit-heading">
        <h3 id={titleId}>3D opening view</h3>
        <button type="button" autoFocus onClick={onDismiss}><ArrowLeft size={16} aria-hidden="true" />Back to film</button>
      </header>
      {failed ? <p role="status">The 3D view couldn’t load. Return to the film to continue watching.</p>
        : Viewer ? <Viewer face={face} rivalFace={rivalFace} whiteTone={whiteTone} blueTone={blueTone} facialHair={facialHair} rivalFacialHair={rivalFacialHair} performerSide={performerSide} onUnavailable={unavailable} />
          : <p role="status">Loading the 3D opening…</p>}
    </dialog>
  );
}
