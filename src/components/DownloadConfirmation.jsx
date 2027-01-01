import { useEffect, useId, useRef } from 'react';
import { Box } from 'lucide-react';
import { openingDownloadMB } from '../animation/openingDownload.js';

export default function DownloadConfirmation({ title, href, viewerMB, onDecision }) {
  const dialog = useRef(null);
  const id = useId();
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog ref={dialog} className="download-confirmation" aria-labelledby={id} aria-describedby={id + '-size'}
      onClose={event => onDecision(event.currentTarget.returnValue === 'opening')}>
      <div className="download-technique"><Box size={18} aria-hidden="true" />{title}</div>
      <h2 id={id}>{href ? 'Download full 3D animation?' : 'Download 3D opening view?'}</h2>
      <p id={id + '-size'}>
        {href
          ? <>The first download can use up to <strong>{viewerMB} MB</strong>. The animation opens in a new tab.</>
          : <>The first download is up to <strong>{openingDownloadMB} MB</strong>, depending on the fighters.</>}
      </p>
      <div className="download-actions">
        <button className="secondary-button" type="button" autoFocus onClick={() => dialog.current.close()}>Cancel</button>
        {href
          ? <a className="primary-button" href={href} target="_blank" rel="noopener"
              onClick={() => dialog.current.close()}>Continue</a>
          : <button className="primary-button" type="button" onClick={() => dialog.current.close('opening')}>Continue</button>}
      </div>
    </dialog>
  );
}
