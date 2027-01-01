import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { openingDownloadMB } from '../animation/openingDownload.js';

function OpeningProgress({ loaded = 0, total = openingDownloadMB * 1e6, estimated = true, complete = false }) {
  const fraction = complete ? 1 : Math.min(0.999, loaded / total);
  const percent = Math.floor(fraction * 100);
  const left = Math.max(0, total - loaded);
  return (
    <div className="opening-download-progress">
      <div><span role="status">{complete ? 'Preparing animation…' : 'Downloading 3D view'}</span>
        <strong>{percent}%</strong></div>
      <progress aria-label="3D opening download" value={fraction} max="1" />
      <div>
        <span>{(loaded / 1e6).toFixed(1)} MB downloaded</span>
        <span>{estimated ? 'Up to ' : ''}{left && left < 50000 ? '<0.1' : (left / 1e6).toFixed(1)} MB left</span>
      </div>
    </div>
  );
}

export default function OpeningOrbitDialog({ performerSide, fighter, opponent, triggerRef, onDismiss }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const [Viewer, setViewer] = useState(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [transfer, setTransfer] = useState(null);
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
    <dialog className="opening-orbit-dialog" data-loading={loading && !failed} ref={dialogRef} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}>
      <header className="opening-orbit-heading">
        <h3 id={titleId}>3D opening view</h3>
        <button type="button" autoFocus onClick={onDismiss}><ArrowLeft size={16} aria-hidden="true" />{loading && !failed ? 'Cancel download' : 'Back to film'}</button>
      </header>
      {loading && !failed && <OpeningProgress {...transfer} />}
      {failed ? <p role="status">The 3D view couldn’t load. Return to the film to continue watching.</p>
        : Viewer && <Viewer fighter={fighter} opponent={opponent} performerSide={performerSide}
            onUnavailable={unavailable} onLoadingChange={setLoading} onProgress={setTransfer} />}
    </dialog>
  );
}
