import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';
import { accountRequest } from '../playerApi.js';
import { activityAllowed, isTestTab, observeActivityPreferences, setTestTab } from '../playActivity.js';
import './PlayActivity.css';

const pageSize = 25;
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Denver', timeZoneName: 'short',
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const results = { win: 'Win', loss: 'Loss', pass: 'Passed', fail: 'Failed' };
const eventTypes = { match_start: 'Match started', match_complete: 'Match finished', training_complete: 'Training' };

export function ActivityTime({ value }) {
  if (!value) return 'None recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return <time dateTime={date.toISOString()} title={date.toISOString()}>{clock.format(date)}</time>;
}

function ActivityEvent({ entry }) {
  const participant = entry.userId
    ? entry.username || 'Account ' + entry.userId.slice(0, 8)
    : 'Guest ' + entry.guestId.slice(0, 8);
  const location = [entry.region, entry.country].filter(Boolean).join(', ') || 'Unknown';
  const detail = [entry.mode, entry.technique].filter(Boolean).join(' · ').replace(/[-_]/g, ' ');
  return (
    <li>
      <details>
        <summary>
          <span><ActivityTime value={entry.at} /></span>
          <span><b>{participant}</b>
            <small data-test={entry.internal}>{entry.internal ? 'Internal test' : 'Player'}</small>
          </span>
          <span>{eventTypes[entry.kind]}{entry.result && ' · ' + results[entry.result]}
            {detail && <small>{detail}</small>}
          </span>
          <span>{location}<small>Estimated location</small></span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <dl className="play-details">
          {entry.userId && <div><dt>Registered</dt><dd><ActivityTime value={entry.registeredAt} /></dd></div>}
          <div><dt>First match finished</dt><dd><ActivityTime value={entry.firstMatchAt} /></dd></div>
          <div><dt>First training passed</dt><dd><ActivityTime value={entry.firstTrainingAt} /></dd></div>
          <div><dt>Game build</dt><dd><code>{entry.build || 'Unknown'}</code></dd></div>
        </dl>
      </details>
    </li>
  );
}

function ActivityReport({ token, expire, history, setHistory, revision }) {
  const [query, setQuery] = useState(() => ({
    page: 1, days: history.id ? 365 : 30, audience: history.id ? 'all' : 'players',
    identity: history.id ? 'account' : 'all', location: 'all', activity: 'all',
    ...(history.id && { userId: history.id }),
  }));
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const pages = Math.max(1, Math.ceil((report?.total ?? 0) / pageSize));

  useEffect(() => {
    let active = true;
    setReport(null);
    setError('');
    // Ignore stale responses when the admin changes filters or closes the panel.
    async function load() {
      if (!active) return;
      try {
        const data = await accountRequest('admin-play-history', query, token);
        if (!active) return;
        if (!Array.isArray(data?.events) || !Number.isInteger(data.total) || !data.summary) {
          throw new Error('Unable to load activity. Refresh to try again.');
        }
        const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
        if (query.page > lastPage) setQuery({ ...query, page: lastPage });
        else setReport(data);
      } catch (failure) {
        if (!active) return;
        if (failure.status === 401 || failure.status === 403) expire();
        else setError(failure.message || 'Unable to load activity. Refresh to try again.');
      }
    }
    queueMicrotask(load);
    return () => { active = false; };
  }, [query, token, revision]);

  const update = patch => setQuery({ ...query, page: 1, ...patch });
  return (
    <>
      {history.id && <div className="player-admin-bar">
        <strong>Activity for {history.name}</strong>
        <button className="play-link" type="button" onClick={() => setHistory({})}>Show all participants</button>
      </div>}
      <div className="play-filters">
        <label>Audience
          <select value={query.audience} onChange={e => update({ audience: e.target.value })}>
            <option value="players">Players only</option>
            <option value="tests">Internal tests only</option>
            <option value="all">Players and tests</option>
          </select>
        </label>
        {!history.id && <label>Participant
          <select value={query.identity} onChange={e => update({ identity: e.target.value })}>
            <option value="all">Accounts and guests</option>
            <option value="account">Accounts only</option>
            <option value="guest">Guests only</option>
          </select>
        </label>}
        <label>Estimated location
          <select value={query.location} onChange={e => update({ location: e.target.value })}>
            <option value="all">All locations</option>
            <option value="utah">Utah</option>
            <option value="outside-utah">Outside Utah</option>
            <option value="unknown">Unknown</option>
          </select>
        </label>
        <label>Activity
          <select value={query.activity} onChange={e => update({ activity: e.target.value })}>
            <option value="all">All activity</option>
            <option value="matches">Completed matches</option>
            <option value="training">Passed training</option>
          </select>
        </label>
        <label>Period
          <select value={query.days} onChange={e => update({ days: Number(e.target.value) })}>
            <option value="1">Last 24 hours</option>
            {[7, 30, 90, 365].map(days => <option key={days} value={days}>Last {days} days</option>)}
          </select>
        </label>
        <button type="button" className="secondary-button" onClick={() => setQuery({ ...query })}>
          <RefreshCw size={16} /> Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <p role="status" className="player-admin-busy">Loading activity…</p>}
      {report && <>
        <dl className="play-counts">
          <div><dt>Active accounts</dt><dd>{report.summary.accounts}</dd></div>
          <div><dt>Guest sessions</dt><dd>{report.summary.guests}</dd></div>
          <div><dt>Matches finished</dt><dd>{report.summary.matches}</dd></div>
          <div><dt>Training passed</dt><dd>{report.summary.training}</dd></div>
        </dl>
        <p>Times show when the server received events in Utah time. Guest sessions can repeat and players can opt out.
          Network locations are estimates. Relays and VPNs can show a different state or country.</p>
        {!report.total ? <p role="status">No activity matches these filters.</p> : <>
          <div className="player-admin-bar">
            <strong aria-live="polite">{report.total} {report.total === 1 ? 'event' : 'events'} · Newest first</strong>
            <span>Page {query.page} of {pages}</span>
          </div>
          <ol className="play-events" aria-label="Play history">
            {report.events.map(entry => <ActivityEvent key={entry.eventId} entry={entry} />)}
          </ol>
          {pages > 1 && <div className="player-admin-bar">
            <button type="button" className="secondary-button" disabled={query.page === 1}
              onClick={() => update({ page: query.page - 1 })}>Previous events</button>
            <button type="button" className="secondary-button" disabled={query.page === pages}
              onClick={() => update({ page: query.page + 1 })}>Next events</button>
          </div>}
          <p>Expand an event for the game build and first recorded completions for that account or guest session.
            First completions cover all locations over 365 days and keep tests separate from player activity.</p>
        </>}
      </>}
    </>
  );
}

export default function PlayActivity({ token, expire, history, setHistory, revision }) {
  const testing = useSyncExternalStore(observeActivityPreferences, isTestTab);
  const allowed = useSyncExternalStore(observeActivityPreferences, activityAllowed);
  const heading = useRef(null);
  useEffect(() => {
    if (history?.id) {
      heading.current.focus({ preventScroll: true });
      heading.current.scrollIntoView({ block: 'start' });
    }
  }, [history]);

  return (
    <section className="panel player-admin play-activity" aria-labelledby="play-title">
      <div className="player-admin-bar">
        <div>
          <h2 id="play-title" ref={heading} tabIndex={-1}>Play activity</h2>
          <p>Review matches and training for accounts and guests. {testing && <b data-test="true">Test mode is on in this tab.</b>}</p>
        </div>
        <button type="button" className="secondary-button" aria-expanded={Boolean(history)}
          onClick={() => setHistory(history ? null : {})}>
          {history ? <>Hide activity <ChevronUp size={17} /></> : <>View activity <ChevronDown size={17} /></>}
        </button>
      </div>
      {history && <>
        <div className="play-test">
          <label>
            <input type="checkbox" checked={testing} onChange={event => setTestTab(event.target.checked)} />
            Test mode for this tab
          </label>
          <p>Labels new guest and account play as internal tests until you turn it off or close this tab.
            Use Manage accounts to mark a tester across devices.</p>
          {!allowed && <p role="status">Your privacy settings currently prevent this browser from recording play, including tests.</p>}
        </div>
        <ActivityReport key={history.id || 'all'} {...{ token, expire, history, setHistory, revision }} />
      </>}
    </section>
  );
}
