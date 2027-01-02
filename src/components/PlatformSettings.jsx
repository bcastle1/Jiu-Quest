import { useEffect, useState } from 'react';
import { submissionSpeedLimits } from '../arena/bonuses.js';
import { defendPositionScore } from '../arena/exchange.js';
import { matchupDefaults, validMusic, validOutcome } from '../platformSettings.js';

// Use the same settings revision for independent sections. A change to another
// section can advance that revision without displacing an open draft.
export function usePlatformDraft(shared, field, published, onSaved) {
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState('');
  const source = JSON.stringify(published);
  const conflict = draft && published && draft.source !== source;
  const unavailable = shared.error || !shared.snapshot || !published;
  const busy = status === 'saving';
  const disabled = Boolean(busy || unavailable || conflict);
  const value = draft?.value ?? published;
  const invalid = draft && !(field === 'music' ? validMusic(value) : validOutcome(value));

  function edit(next) {
    if (disabled) return;
    setStatus('');
    setDraft(JSON.stringify(next) === source ? null : { value: next, source });
  }

  async function save() {
    if (!draft || disabled || invalid) return;
    setStatus('saving');
    try {
      const saved = await shared.publish({ version: shared.snapshot.version, [field]: value });
      if (JSON.stringify(saved[field]) !== JSON.stringify(value)) throw new Error('Unconfirmed settings');
      onSaved?.(saved);
      setDraft(null);
      setStatus('saved');
    } catch (reason) {
      setStatus(reason.status === 401 ? 'expired' : reason.status === 409 ? 'changed' : 'failed');
    }
  }

  const message = busy ? 'Saving changes…'
    : shared.error ? 'Couldn’t load the latest settings. Retry before saving.'
    : unavailable ? 'Loading settings…'
    : conflict ? 'Another admin changed these settings. Discard your edits to review the latest version.'
    : invalid ? (field === 'music'
      ? 'Check track titles, BPM (90–180) and audio links. Use a site path or HTTPS audio file without a query or fragment.'
      : 'Check the Academy weights before saving.')
    : status === 'expired' ? 'Sign in again, then retry your save.'
    : status === 'changed' ? 'Settings changed during the save. Review your edits and try again.'
    : status === 'failed' ? 'Couldn’t confirm the save. Your edits are still here. Try again.'
    : status === 'saved' ? 'Changes saved for all players.'
    : draft ? 'Unsaved changes. Leaving Admin discards them.' : 'No unsaved changes.';
  const label = field === 'music' ? 'music settings' : 'Academy weights';
  const controls = (
    <div className="platform-save">
      <p role="status" data-state={shared.error || conflict || invalid ? 'failed' :
        status === 'saved' ? 'published' : status || (draft ? 'draft' : 'ready')}>{message}</p>
      <div>
        {shared.error && <button type="button" className="secondary-button" onClick={shared.refresh}>Retry settings</button>}
        {draft && <button type="button" className="secondary-button" disabled={busy}
          onClick={() => { setDraft(null); setStatus(''); }}>Discard {label}</button>}
        <button type="button" className="primary-button" onClick={save} disabled={disabled || !draft || Boolean(invalid)}>
          Save {label}
        </button>
      </div>
    </div>
  );
  return { value, edit, disabled, controls };
}

// The complete library lives only in the authenticated editor, never in a
// player's saved state. Refresh it if the public revision advances.
export function useMusicEditor(shared, active, defaults) {
  const { loadMusic, snapshot } = shared;
  const [library, setLibrary] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const current = library && library.session === loadMusic && library.version === snapshot?.version;
  useEffect(() => {
    if (!active || current || !snapshot) return;
    let discarded = false;
    setFailed(false);
    loadMusic().then(result => {
      if (!discarded) setLibrary({ ...result, session: loadMusic });
    }).catch(() => { if (!discarded) setFailed(true); });
    return () => { discarded = true; };
  }, [active, current, snapshot, loadMusic, retry]);
  const editor = usePlatformDraft(shared, 'music', current ? library.music ?? defaults : null,
    ({ version, music }) => setLibrary({ version, music, session: loadMusic }));
  if (!current && failed) {
    return { ...editor, controls: <div className="platform-save" role="alert">
      Couldn’t load the complete music library.{' '}
      <button className="secondary-button" onClick={() => setRetry(count => count + 1)}>Retry library</button>
    </div> };
  }
  return editor;
}

export function ArenaWeights({ editor, fighter, belt }) {
  const { value, edit, disabled, controls } = editor;
  const { maxBonus, baseCap } = submissionSpeedLimits(value.algorithm.submissionSpeed);
  function percentSlider(key, label, max, help) {
    const percent = value.algorithm[key];
    return (
      <div className="matchup-weight">
        <label htmlFor={key}>{label} <strong>{percent}%</strong></label>
        <input type="range" id={key} aria-label={label} aria-valuetext={percent + '%'}
          aria-describedby={key + '-help'} min={0} max={max} step={1} disabled={disabled} value={percent}
          onChange={event => edit({ ...value, algorithm: { ...value.algorithm, [key]: Number(event.target.value) } })} />
        <p id={key + '-help'}>{help}</p>
      </div>
    );
  }
  function sliders(field) {
    const category = field === 'categoryWeights';
    return (
      <div className="slider-grid">
        {Object.entries(value[field]).filter(([key]) => !Object.hasOwn(matchupDefaults, key)).map(([key, weight]) => (
          <label key={key}>
            <span>{key}</span>
            <input type="range" aria-label={key} disabled={disabled}
              aria-describedby={key === 'submissionSpeed' ? 'submission-speed-help' : undefined}
              min={category ? 0.4 : key === 'npcVariance' || key === 'submissionSpeed' ? 0 : 0.1}
              max={category ? 1.6 : key === 'npcVariance' ? 35 : 2}
              step={category ? 0.01 : key === 'npcVariance' ? 1 : 0.05}
              value={weight}
              onChange={event => edit({ ...value, [field]: { ...value[field], [key]: Number(event.target.value) } })} />
            <strong>{weight}</strong>
          </label>
        ))}
      </div>
    );
  }
  return (
    <section className="panel platform-outcome" aria-label="Shared Academy weights">
      <div className="arena-weights">
        <h2>Academy Outcome Weights</h2>
        <p id="submission-speed-help">
          {maxBonus > 0
            ? `A perfect order in 10 of 30 seconds adds up to ${Number((maxBonus * 2 / 3).toFixed(1))} percentage points. Timed moves can reach ${Number(baseCap.toFixed(1))}% before the speed bonus and 100% with it.`
            : 'Speed is off. Raise submissionSpeed to reward players who submit a perfect order early.'}
        </p>
        {sliders('algorithm')}
      </div>
      <div className="arena-weights">
        <h2>Move Category Multipliers</h2>
        <p>Saving updates the Academy for all players. Tournament matches keep the settings they started with.</p>
        {sliders('categoryWeights')}
      </div>
      <div className="arena-weights matchup-weights">
        <h2>Defense and Strikes</h2>
        <p>The game compares the two move scores to decide the exchange. Scores cap at 100%.</p>
        {percentSlider('defendPositionPercent', 'Defend Position strength', 200, <>
          100% keeps normal strength. Players score from base technique, defense, position, belt and matches.
          Computer rivals use difficulty, defense, position, stripes and variance. With these settings,{' '}
          <bdi>{fighter.name}</bdi> scores <strong>{defendPositionScore(fighter, belt, value)}%</strong>.
          A fourth defense in a row still loses the exchange.
        </>)}
        {percentSlider('takedownVsStrikePercent', 'Takedown bonus vs. strikes', 100, <>
          When someone punches or kicks from standing, the opposing takedown gets this bonus.
          A 40% score becomes <strong>{Math.round(40 * (1 + value.algorithm.takedownVsStrikePercent / 100))}%</strong> before speed bonuses.
          Set to 0% to turn it off.
        </>)}
      </div>
      {controls}
    </section>
  );
}
