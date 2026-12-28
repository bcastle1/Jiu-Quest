import { useEffect, useState } from 'react';
import { normalizeRivals } from './rivals.js';

// Keep Admin edits apart from the last confirmed roster used by players.
// The hook stays mounted when the admin leaves the editor for the Arena.
export function useSharedRivals({ snapshot, nameFilter, publish, refresh, error }, local) {
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState('');
  const published = snapshot?.rivals ?? local;
  const revision = snapshot?.rivalVersion ?? 0;
  const conflict = draft && status !== 'saving' && draft.rivalVersion !== revision;
  const disabled = !snapshot || Boolean(conflict) || status === 'reloading';

  function change(update) {
    if (disabled) return;
    setDraft(current => ({
      rivals: update(current?.rivals ?? published),
      rivalVersion: current?.rivalVersion ?? revision,
    }));
    setStatus(current => current === 'saving' ? current : '');
  }

  useEffect(() => {
    if (!draft || disabled || status) return;
    // Coalesce slider input and allow one conditional write at a time.
    const timer = setTimeout(async () => {
      const rivals = normalizeRivals(draft.rivals, nameFilter);
      if (!rivals) return setStatus('invalid');
      setStatus('saving');
      try {
        const saved = await publish({ rivals, rivalVersion: draft.rivalVersion });
        if (saved.rivalVersion !== draft.rivalVersion + 1 || !saved.rivals) throw new Error('Unconfirmed roster');
        // An edit made during this request starts at the acknowledged revision.
        setDraft(current => current === draft ? null : { ...current, rivalVersion: saved.rivalVersion });
        setStatus('');
      } catch (reason) {
        setStatus(reason.status === 401 ? 'expired' : reason.status === 400 ? 'invalid' : 'failed');
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [draft, disabled, status, publish, nameFilter]);

  useEffect(() => {
    if (!draft) return;
    const warn = event => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draft]);

  async function reload() {
    setStatus('reloading');
    const result = await refresh();
    if (result) setDraft(null);
    setStatus(result || !draft ? '' : 'failed');
  }

  const state = status === 'reloading' ? status : conflict ? 'conflict' : status ||
    (draft ? 'saving' : error ? 'offline' : !snapshot ? 'loading' : snapshot.rivals ? 'shared' : 'local');
  return { published, rows: draft?.rivals ?? published, state, disabled, change,
    retry: () => setStatus(''), reload, share: () => change(rows => rows) };
}
