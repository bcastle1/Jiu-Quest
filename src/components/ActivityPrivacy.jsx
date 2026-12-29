import { useSyncExternalStore, useState } from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck } from 'lucide-react';
import { canUseAccounts } from '../playerApi.js';
import { activityAllowed, allowActivity, privacySignal, observeActivityPreferences, isTestTab } from '../playActivity.js';
import './ActivityPrivacy.css';

export default function ActivityPrivacy({ Modal }) {
  const [open, setOpen] = useState(false);
  const enabled = useSyncExternalStore(observeActivityPreferences, activityAllowed);
  const testing = useSyncExternalStore(observeActivityPreferences, isTestTab);
  if (!canUseAccounts) return null;
  return <>
    <button type="button" className="activity-privacy" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <ShieldCheck size={14} aria-hidden="true" />
      <span>{enabled ? (testing ? 'Test mode' : 'Play history on') : 'Play history off'} · </span>Privacy
    </button>
    {open && createPortal(
      <Modal title="Play history & privacy" onClose={() => setOpen(false)}>
        <div className="gate-form activity-consent">
          <p>JiuQuest uses private play history to measure game use and separate internal testing from player activity.</p>
          <p>When enabled, we record match starts and results, training attempts, the time received, game version and estimated country and state or region. Network estimates can be wrong. We don’t request GPS or store IP addresses in this history.</p>
          <p>Signed-in events use your account. Guest events use a random session ID that resets after 30 minutes of inactivity. Admins can review up to 365 days of activity. Older events are removed on the next recorded play.</p>
          {privacySignal() ? <p role="status">Your browser’s privacy signal has turned play history off.</p> :
            <label className="play-permission">
              <input type="checkbox" checked={enabled} onChange={event => allowActivity(event.target.checked)} />
              Allow play history on this browser
            </label>}
          <p>Turning this off stops new records for guests and accounts. You can still play, save progress and use the leaderboard.</p>
          <button type="button" autoFocus className="primary-button" onClick={() => setOpen(false)}>Done</button>
        </div>
      </Modal>, document.querySelector('.app-shell.jq-game') || document.body)}
  </>;
}
