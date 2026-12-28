import {
  defaultLeaderboardWeights, leaderboardLabels, leaderboardSize, maxLeaderboardWeight, validLeaderboardWeights,
} from '../leaderboardWeights.js';
import './LeaderboardSettings.css';

export default function LeaderboardSettings({ weights, disabled, onChange }) {
  const baseWin = weights.match + weights.win;
  const fields = keys => keys.map(key => (
    <label key={key}>
      {leaderboardLabels[key]}
      <input type="number" inputMode="numeric" min={key === 'traditional' ? 1 : key === 'legendary' ? 2 : 0}
        max={maxLeaderboardWeight} step="1" required disabled={disabled} value={weights[key]}
        onChange={event => onChange(key, event.target.value === '' ? '' : event.target.valueAsNumber)} />
    </label>
  ));
  function restore() {
    for (const [key, value] of Object.entries(defaultLeaderboardWeights)) {
      if (value !== weights[key]) onChange(key, value);
    }
  }
  return (
    <section className="leaderboard-settings" aria-labelledby="leaderboard-scoring">
      <div className="leaderboard-settings-heading">
        <div>
          <h2 id="leaderboard-scoring">Leaderboard scoring</h2>
          <p>Publishing recalculates each fighter’s score separately. Multiple fighters from one roster can make the top {leaderboardSize}. Arena match outcomes stay the same.</p>
        </div>
        <button type="button" className="secondary-button" disabled={disabled} onClick={restore}>
          Restore scoring defaults
        </button>
      </div>
      <div className="leaderboard-settings-groups">
        <div role="group" aria-label="Match points">
          <h3>Match points</h3>
          {fields(['match', 'win', 'traditional', 'legendary'])}
          {validLeaderboardWeights(weights) && (
            <p className="leaderboard-win-preview" aria-live="polite">
              <strong>Points per win</strong>
              <span>Easy {baseWin}</span>
              <span>Traditional {baseWin + weights.traditional}</span>
              <span>Legendary {baseWin + weights.legendary}</span>
            </p>
          )}
        </div>
        <div role="group" aria-label="Rank and training points">
          <h3>Rank and training points</h3>
          {fields(['belt', 'stripe', 'rep', 'learned', 'mastered'])}
        </div>
      </div>
      <p>Every completed match counts. Wins add the win bonus, plus any extra for the recorded mode.
        Fighters keep stripe points after promotion and earn technique bonuses at 5 and 50 clean reps.</p>
    </section>
  );
}
