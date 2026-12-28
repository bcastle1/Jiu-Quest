import {
  defaultLeaderboardWeights, leaderboardLabels, leaderboardSize, maxLeaderboardWeight, validLeaderboardWeights,
} from '../leaderboardWeights.js';
import { arenaLeaderboardPoints } from '../arena/leaderboardPoints.js';
import { arenaModeLabels, arenaModes } from '../arenaModes.js';
import './LeaderboardSettings.css';

const exampleRival = { difficulty: 83 };

export default function LeaderboardSettings({ weights, disabled, onChange }) {
  const { rival } = arenaLeaderboardPoints(weights, exampleRival, 'easy');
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
          {fields(['match', 'win', 'traditional', 'legendary', 'rivalDifficulty'])}
          {validLeaderboardWeights(weights) && (
            <p className="leaderboard-win-preview" aria-live="polite">
              <strong>Difficulty {exampleRival.difficulty} adds {rival} points</strong>
              {arenaModes.map(mode => (
                <span key={mode}>{arenaModeLabels[mode]} {arenaLeaderboardPoints(weights, exampleRival, mode).win}</span>
              ))}
              <span>Loss {weights.match}</span>
            </p>
          )}
        </div>
        <div role="group" aria-label="Rank and training points">
          <h3>Rank and training points</h3>
          {fields(['belt', 'stripe', 'rep', 'learned', 'mastered'])}
        </div>
      </div>
      <p>Wins earn both the mode and rival bonuses. Publishing a new rate recalculates all wins with a recorded rival difficulty.
        Set the rate to 0 to turn off the rival bonus. Editing a rival only affects future matches.</p>
      <p>Every completed match counts.
        Fighters keep stripe points after promotion and earn technique bonuses at 5 and 50 clean reps.</p>
    </section>
  );
}
