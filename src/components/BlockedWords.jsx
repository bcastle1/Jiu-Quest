import { useEffect, useRef, useState } from 'react';
import { Plus, ShieldBan, X } from 'lucide-react';
import { defaultBlockedWords, maxBlockedWords, normalizeBlockedWord } from '../nameModeration.js';
import './BlockedWords.css';

export default function BlockedWords({ shared }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  return (
    <>
      <button ref={trigger} type="button" className="secondary-button blocked-words-trigger"
        aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ShieldBan size={18} aria-hidden="true" /> Blocked words
      </button>
      {open && <WordEditor shared={shared} onClose={() => { setOpen(false); trigger.current.focus(); }} />}
    </>
  );
}

function WordEditor({ shared, onClose }) {
  const { snapshot, blockedWords = defaultBlockedWords, error, refresh, publish } = shared;
  const dialog = useRef(null);
  const input = useRef(null);
  const search = useRef(null);
  const [draft, setDraft] = useState(null);
  const [entry, setEntry] = useState('');
  const [invalid, setInvalid] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [discard, setDiscard] = useState(false);
  const busy = status === 'saving' || status === 'loading';
  const conflict = status === 'conflict' || (draft && draft.version !== snapshot?.version);
  const unavailable = error || status === 'unavailable';
  const disabled = busy || !snapshot || unavailable || conflict || status === 'expired';
  const words = draft?.words ?? blockedWords;
  const filter = normalizeBlockedWord(query) || query.trim().toLowerCase();
  const visible = words.filter(word => word.includes(filter)).sort();
  const pending = Boolean(entry.trim());
  const dirty = Boolean(draft || pending);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  function close() {
    if (busy) return;
    if (dirty) setDiscard(!discard);
    else dialog.current.close();
  }

  function edit(next, message) {
    const changed = next.length !== blockedWords.length || next.some(word => !blockedWords.includes(word));
    setDraft(changed ? { words: next, version: snapshot.version } : null);
    setInvalid('');
    setStatus(message);
  }

  function add(event) {
    event.preventDefault();
    if (disabled) return;
    const word = normalizeBlockedWord(entry);
    if (!word) setInvalid('Enter 1–28 letters or digits.');
    else if (words.includes(word)) setInvalid('“' + word + '” is already on the list.');
    else if (words.length >= maxBlockedWords) setInvalid('The list is full. Remove a word first.');
    else {
      edit([...words, word], 'Added “' + word + '”.');
      setEntry('');
      setQuery('');
      return;
    }
    input.current.focus();
  }

  function remove(event, word) {
    const row = event.currentTarget.closest('li');
    const neighbor = row.nextElementSibling ?? row.previousElementSibling;
    (neighbor?.querySelector('button') ?? search.current).focus();
    edit(words.filter(item => item !== word), 'Removed “' + word + '”.');
  }

  async function save() {
    if (!draft || disabled || pending) return;
    setStatus('saving');
    try {
      await publish({ version: draft.version, blockedWords: draft.words });
      setDraft(null);
      setStatus('saved');
    } catch (reason) {
      if (reason?.status === 409) setStatus('conflict');
      else if (reason?.status === 401) setStatus('expired');
      else setStatus('failed');
    }
  }

  async function reload() {
    if (conflict) {
      setDraft(null);
      setEntry('');
      setInvalid('');
    }
    setStatus('loading');
    try {
      await refresh();
      setStatus('');
    } catch {
      setStatus('unavailable');
    }
  }

  let issue = '';
  if (!busy) {
    if (conflict) issue = 'Another admin saved newer settings. Reload to review the latest list.';
    else if (unavailable) issue = 'Couldn’t load the latest list. Try again before editing.';
    else if (status === 'expired') issue = 'Your session expired. Reopen Admin to sign in.';
    else if (status === 'failed') issue = 'Couldn’t confirm the save. Your edits are still here. Try again.';
  }
  const feedback = status === 'saving' ? 'Saving changes…'
    : status === 'loading' || !snapshot ? 'Loading blocked words…'
    : pending ? 'Add the word or clear the field before saving.'
    : status === 'saved' ? 'Changes saved for all players.'
    : (status ? status + ' ' : '') + (draft ? 'Unsaved changes.' : '');

  return (
    <dialog ref={dialog} className="blocked-words" aria-labelledby="blocked-words-title"
      aria-describedby="blocked-words-help" onClose={onClose}
      onCancel={event => { event.preventDefault(); close(); }}>
      <header inert={discard}>
        <h2 id="blocked-words-title">Blocked words</h2>
        <button type="button" className="word-icon" aria-label="Close blocked words" disabled={busy} onClick={close}>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <div className="word-editor" inert={discard}>
        <p id="blocked-words-help">
          Words can match anywhere in usernames and fighter names. Short entries can block many names.
          Removing a word still leaves other matching rules in place.
        </p>
        <form onSubmit={add}>
          <label htmlFor="blocked-word-entry">Word to block</label>
          <input ref={input} id="blocked-word-entry" value={entry} disabled={disabled}
            autoComplete="off" spellCheck={false} autoCapitalize="none"
            aria-invalid={Boolean(invalid)} aria-describedby="blocked-word-hint"
            onChange={event => { setEntry(event.target.value); setInvalid(''); }} />
          <button type="submit" className="secondary-button" disabled={disabled}>
            <Plus size={17} aria-hidden="true" /> Add word
          </button>
          <span id="blocked-word-hint" role={invalid ? 'alert' : undefined}>
            {invalid || 'Use 1–28 letters or digits. Spaces, hyphens and underscores are ignored.'}
          </span>
        </form>
        <div className="word-search">
          <input ref={search} type="search" aria-label="Search blocked words" placeholder="Search blocked words"
            value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" spellCheck={false} />
          <span aria-live="polite">{snapshot && (filter ? visible.length + ' of ' + words.length : words.length + ' / ' + maxBlockedWords)}</span>
        </div>
        <ul aria-label="Blocked words list">
          {snapshot && visible.map(word => (
            <li key={word}>
              <span>{word}</span>
              <button type="button" className="word-icon" aria-label={'Remove ' + word} disabled={disabled}
                onClick={event => remove(event, word)}>
                <X size={17} aria-hidden="true" />
              </button>
            </li>
          ))}
          {snapshot && !visible.length && <li className="word-empty">
            {words.length ? 'No matching words.' : 'No words blocked.'}
          </li>}
        </ul>
      </div>
      <footer key={discard ? 'confirm' : 'actions'}>
        {discard ? (
          <>
            <span role="alert">Discard unsaved changes?</span>
            <button type="button" className="secondary-button" autoFocus onClick={() => setDiscard(false)}>Keep editing</button>
            <button type="button" className="primary-button" onClick={() => dialog.current.close()}>Discard changes</button>
          </>
        ) : (
          <>
            {issue ? <span role="alert">{issue}</span> : <span role="status" data-saved={status === 'saved' && !pending}>{feedback}</span>}
            <button type="button" className="secondary-button" disabled={busy} autoFocus={dirty} onClick={close}>
              {dirty ? 'Cancel' : 'Close'}
            </button>
            {conflict || unavailable ? (
              <button type="button" className="primary-button" onClick={reload} disabled={busy}>
                {conflict ? 'Discard and reload' : 'Retry'}
              </button>
            ) : (
              <button type="button" className="primary-button" disabled={disabled || !draft || pending} onClick={save}>
                Save changes
              </button>
            )}
          </>
        )}
      </footer>
    </dialog>
  );
}
