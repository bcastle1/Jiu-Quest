import { useState } from 'react';
import {
  isMoveVisible, sameEndings, samePositions, updateArenaEnd, updateArenaEndsByStart, updateArenaStarts, updateAvailability,
} from '../moveAvailability.js';
import { arenaModes, arenaModeLabels, maxArenaSeconds, validArenaSeconds, validTechniqueSeconds } from '../arenaModes.js';
import {
  maxFighterLimit, maxLeaderboardWeight, storedFighterLimit, validFighterLimit, validLeaderboardWeights,
} from '../leaderboardWeights.js';
import LeaderboardSettings from './LeaderboardSettings.jsx';
import MoveAvailability from './MoveAvailability.jsx';

const messages = {
  loading: 'Loading published settings…',
  saving: 'Publishing changes…',
  published: 'Changes published for all visitors.',
  unavailable: 'Couldn’t load the latest settings. Try again before editing.',
  conflict: 'Someone published newer settings. Discard your draft and reload to review them.',
  expired: 'Your session expired. Reopen Admin to sign in. Reloading this page discards unpublished changes.',
  failed: 'Couldn’t confirm publication. Your draft is still here. Try publishing again.',
  invalidTime: `Enter a whole number from 1 to ${maxArenaSeconds} seconds for each timer.`,
  invalidLimit: `Enter a whole number from 1 to ${maxFighterLimit} for fighters per account.`,
  invalidWeights: `Use whole points from 0 to ${maxLeaderboardWeight}. For wins, Traditional needs at least 1 extra point and Legendary needs more. For losses, Legendary must be at least as high as Traditional.`,
};

function TimerField({ label, seconds, disabled, description, onChange }) {
  return (
    <label>
      {label}
      <span>
        <input type="number" inputMode="numeric" min="1" max={maxArenaSeconds} step="1" required
          aria-label={label + ' seconds'} aria-describedby={description} disabled={disabled} value={seconds}
          onChange={event => onChange(event.target.value === '' ? '' : Number(event.target.value))} />
        sec
      </span>
    </label>
  );
}

export default function PublishMoves({ shared }) {
  const { snapshot, arenaSeconds, tournamentSeconds, defaultArenaMode, leaderboardWeights, error, refresh, publish } = shared;
  const maxFightersPerAccount = storedFighterLimit(snapshot);
  const arenaStarts = snapshot?.arenaStarts ?? {};
  const arenaEnds = snapshot?.arenaEnds ?? {};
  const arenaEndsByStart = snapshot?.arenaEndsByStart ?? {};
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState('');
  const busy = status === 'saving' || status === 'loading';
  // A word-list save advances the shared version without touching this draft.
  const source = JSON.stringify([snapshot?.availability, arenaStarts, arenaEnds, arenaEndsByStart,
    arenaSeconds, tournamentSeconds, defaultArenaMode, leaderboardWeights, maxFightersPerAccount]);
  const conflict = status === 'conflict' || (draft && draft.source !== source);
  const unavailable = error || status === 'unavailable';
  const disabled = busy || !snapshot || unavailable || conflict;
  const times = draft?.arenaSeconds ?? arenaSeconds;
  const tournamentTime = draft?.tournamentSeconds ?? tournamentSeconds;
  const weights = draft?.leaderboardWeights ?? leaderboardWeights;
  const limit = draft?.maxFightersPerAccount ?? maxFightersPerAccount;
  const invalid = !validArenaSeconds(times) || !validTechniqueSeconds(tournamentTime) ? messages.invalidTime
    : !validFighterLimit(limit) ? messages.invalidLimit
    : !validLeaderboardWeights(weights) ? messages.invalidWeights : '';

  function updateDraft(key, changed, update) {
    if (status !== 'expired') setStatus('');
    setDraft((current) => {
      const changes = new Set(current?.changes);
      if (changed) changes.add(key);
      else changes.delete(key);
      if (!changes.size) return null;
      const base = current ?? {
        source, availability: snapshot.availability, arenaStarts, arenaEnds, arenaEndsByStart,
        arenaSeconds, tournamentSeconds, defaultArenaMode, leaderboardWeights, maxFightersPerAccount,
      };
      return { ...base, ...update(base), changes };
    });
  }

  function edit(move, surface, enabled) {
    updateDraft(move.id + ':' + surface, enabled !== isMoveVisible(snapshot.availability, move, surface),
      base => ({ availability: updateAvailability(base.availability, move, surface, enabled) }));
  }

  function editPositions(move, selected, end, endings) {
    const changed = !samePositions(selected, arenaStarts[move.id] ?? move.starts)
      || end !== (arenaEnds[move.id] ?? '')
      || !sameEndings(endings, arenaEndsByStart[move.id]);
    updateDraft('positions:' + move.id, changed, base => ({
      arenaStarts: updateArenaStarts(base.arenaStarts, move, selected),
      arenaEnds: updateArenaEnd(base.arenaEnds, move, end),
      arenaEndsByStart: updateArenaEndsByStart(base.arenaEndsByStart, move, selected, endings),
    }));
  }

  function editTime(mode, seconds) {
    updateDraft('timer:' + mode, seconds !== arenaSeconds[mode],
      base => ({ arenaSeconds: { ...base.arenaSeconds, [mode]: seconds } }));
  }

  function editTournamentTime(seconds) {
    updateDraft('tournamentSeconds', seconds !== tournamentSeconds, () => ({ tournamentSeconds: seconds }));
  }

  function editDefault(mode) {
    updateDraft('defaultArenaMode', mode !== defaultArenaMode, () => ({ defaultArenaMode: mode }));
  }

  function editWeight(key, value) {
    updateDraft('points:' + key, value !== leaderboardWeights[key],
      base => ({ leaderboardWeights: { ...base.leaderboardWeights, [key]: value } }));
  }

  function editLimit(value) {
    updateDraft('maxFightersPerAccount', value !== maxFightersPerAccount, () => ({ maxFightersPerAccount: value }));
  }

  async function save() {
    if (!draft || disabled || invalid) return;
    setStatus('saving');
    try {
      await publish({
        version: snapshot.version, availability: draft.availability,
        arenaStarts: draft.arenaStarts, arenaEnds: draft.arenaEnds, arenaEndsByStart: draft.arenaEndsByStart,
        arenaSeconds: times, tournamentSeconds: tournamentTime, defaultArenaMode: draft.defaultArenaMode, leaderboardWeights: weights,
        maxFightersPerAccount: limit,
      });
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
    else if (invalid) feedback = 'invalid';
  }
  const count = draft?.changes.size ?? 0;
  const summary = count
    ? `${count} unpublished ${count === 1 ? 'change' : 'changes'}. Leaving Admin discards your draft.`
    : 'No unpublished changes.';
  const controls = (
    <div className="availability-publish">
      <p role="status" data-state={feedback || (draft ? 'draft' : 'ready')}>
        {feedback === 'invalid' ? invalid : messages[feedback] ?? summary}
      </p>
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
        <button type="button" className="primary-button" onClick={save} disabled={!draft || disabled || Boolean(invalid)}>
          Publish changes
        </button>
      </div>
    </div>
  );

  return (
    <section className="panel move-availability" aria-label="Shared game settings">
      <div>
        <h2 id="arena-timers">Academy mode and timers</h2>
        <p>Changing the default switches active Academy matches to that mode. Academy timer changes count time already spent. If time runs out, the current sequence submits immediately.</p>
      </div>
      <div className="arena-timer-fields" role="group" aria-labelledby="arena-timers">
        <label className="arena-default-mode">
          Default Academy mode
          <select disabled={disabled} value={draft?.defaultArenaMode ?? defaultArenaMode}
            onChange={event => editDefault(event.target.value)}>
            {arenaModes.map(mode => <option key={mode} value={mode}>{arenaModeLabels[mode]}</option>)}
          </select>
        </label>
        {arenaModes.map(mode => (
          <TimerField key={mode} label={arenaModeLabels[mode]} seconds={times[mode]} disabled={disabled}
            onChange={seconds => editTime(mode, seconds)} />
        ))}
        <TimerField label="Tournament" seconds={tournamentTime} disabled={disabled}
          description="tournament-timer-help" onChange={editTournamentTime} />
      </div>
      <p id="tournament-timer-help">Tournament sets the time per technique for player vs. player matches. Changes apply only to new matches.</p>
      <LeaderboardSettings weights={weights} disabled={disabled} onChange={editWeight}
        maxFightersPerAccount={limit} onLimitChange={editLimit} />
      {controls}
      <MoveAvailability availability={draft?.availability ?? snapshot?.availability ?? {}}
        arenaStarts={draft?.arenaStarts ?? arenaStarts} arenaEnds={draft?.arenaEnds ?? arenaEnds}
        arenaEndsByStart={draft?.arenaEndsByStart ?? arenaEndsByStart}
        onPositionsChange={editPositions}
        onChange={edit} disabled={disabled} draft={Boolean(draft)} />
    </section>
  );
}
