import { useState } from 'react';
import { isMoveVisible, updateAvailability } from '../moveAvailability.js';
import MoveAvailability from './MoveAvailability.jsx';

const messages = {
  loading: 'Loading published settings…',
  saving: 'Publishing changes…',
  published: 'Changes published for all visitors.',
  unavailable: 'Couldn’t load the latest settings. Try again before editing.',
  conflict: 'Someone published newer settings. Discard your draft and reload to review them.',
  expired: 'Your session expired. Reopen Admin to sign in. Reloading this page discards unpublished changes.',
  failed: 'Couldn’t confirm publication. Your draft is still here. Try publishing again.',
};

export default function PublishMoves({ shared }) {
  const { snapshot, error, refresh, publish } = shared;
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState('');
  const busy = status === 'saving' || status === 'loading';
  const conflict = status === 'conflict' || (draft && snapshot && draft.version !== snapshot.version);
  const unavailable = error || status === 'unavailable';
  const disabled = busy || !snapshot || unavailable || conflict;

  function edit(move, surface, enabled) {
    if (status !== 'expired') setStatus('');
    setDraft((current) => {
      const changes = new Set(current?.changes);
      const key = move.id + ':' + surface;
      if (enabled === isMoveVisible(snapshot.availability, move, surface)) changes.delete(key);
      else changes.add(key);
      if (!changes.size) return null;
      return {
        version: snapshot.version,
        availability: updateAvailability(current?.availability ?? snapshot.availability, move, surface, enabled),
        changes,
      };
    });
  }

  async function save() {
    if (!draft || disabled) return;
    setStatus('saving');
    try {
      await publish({ version: draft.version, availability: draft.availability });
      setDraft(null);
      setStatus('published');
    } catch (reason) {
      if (reason?.status === 409) setStatus('conflict');
      else if (reason?.status === 401) setStatus('expired');
      else setStatus('failed');
    }
  }

  async function reload() {
    if (conflict) setDraft(null);
    setStatus('loading');
    try {
      await refresh();
      setStatus('');
    } catch {
      setStatus('unavailable');
    }
  }

  let feedback = status;
  if (!busy) {
    if (conflict) feedback = 'conflict';
    else if (unavailable) feedback = 'unavailable';
    else if (!snapshot) feedback = 'loading';
  }
  const count = draft?.changes.size ?? 0;
  const summary = count
    ? `${count} unpublished ${count === 1 ? 'change' : 'changes'}. Leaving Admin discards your draft.`
    : 'No unpublished changes.';
  const controls = (
    <div className="availability-publish">
      <p role="status" data-state={feedback || (draft ? 'draft' : 'ready')}>{messages[feedback] ?? summary}</p>
      <div>
        {conflict || unavailable ? (
          <button type="button" className="secondary-button" onClick={reload} disabled={busy}>
            {conflict ? 'Discard and reload' : 'Retry'}
          </button>
        ) : (
          <button type="button" className="secondary-button" disabled={!draft || busy}
            onClick={() => { setDraft(null); setStatus(''); }}>
            Discard
          </button>
        )}
        <button type="button" className="primary-button" onClick={save} disabled={!draft || disabled}>
          Publish changes
        </button>
      </div>
    </div>
  );

  return (
    <MoveAvailability availability={draft?.availability ?? snapshot?.availability ?? {}}
      onChange={edit} controls={controls} disabled={disabled} />
  );
}
