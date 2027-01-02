import {
  defaultLeaderboardWeights, leaderboardLabels, leaderboardSize, maxFighterLimit, maxLeaderboardWeight, validLeaderboardWeights,
} from '../leaderboardWeights.js';
import { arenaLeaderboardPoints } from '../arena/leaderboardPoints.js';
import { arenaModeLabels, arenaModes } from '../arenaModes.js';
import { minRivalDifficulty, maxRivalDifficulty, rivalLossStep } from '../rivalDifficulty.js';
import './LeaderboardSettings.css';

const exampleRival = { difficulty: 83 };

function lossPaysMore(weights) {
  // A loss only gains points at these boundaries. Between them a win can
  // only gain ground, so checking the first rating in each group is enough.
  for (let difficulty = minRivalDifficulty; difficulty <= maxRivalDifficulty; difficulty += rivalLossStep) {
    for (const mode of arenaModes) {
      const { win, loss } = arenaLeaderboardPoints(weights, { difficulty }, mode);
      if (loss > win) return true;
    }
  }
  return false;
}

export default function LeaderboardSettings({ weights, disabled, onChange, maxFightersPerAccount, onLimitChange }) {
  const preview = arenaModes.map(mode => ({
    mode, ...arenaLeaderboardPoints(weights, exampleRival, mode),
  }));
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
          <p>Publishing recalculates each fighter’s score separately. Academy match outcomes stay the same.</p>
        </div>
        <button type="button" className="secondary-button" disabled={disabled} onClick={restore}>
          Restore scoring defaults
        </button>
      </div>
      <div className="leaderboard-settings-groups">
        <label>
          Maximum fighters per account in the top {leaderboardSize}
          <input type="number" inputMode="numeric" min="1" max={maxFighterLimit} step="1" required
            aria-describedby="leaderboard-limit-help" disabled={disabled} value={maxFightersPerAccount}
            onChange={event => onLimitChange(event.target.value === '' ? '' : event.target.valueAsNumber)} />
        </label>
        <p id="leaderboard-limit-help">The top {leaderboardSize} shows each account’s highest-ranked fighters up to this limit. All fighters keep their points.</p>
      </div>
      <div className="leaderboard-settings-groups">
        <div role="group" aria-label="Match points">
          <h3>Match and win points</h3>
          {fields(['match', 'win', 'traditional', 'legendary', 'rivalDifficulty'])}
          <h3>Loss bonuses</h3>
          {fields(['lossTraditional', 'lossLegendary', 'lossRival'])}
          <p>Each loss earns match points plus the mode bonus. The rival bonus applies once for
            every full {rivalLossStep} difficulty levels above {minRivalDifficulty} in that match.</p>
        </div>
        <div role="group" aria-label="Rank and training points">
          <h3>Rank and training points</h3>
          {fields(['belt', 'stripe', 'rep', 'learned', 'mastered'])}
          {validLeaderboardWeights(weights) && (
            <div className="leaderboard-match-preview" aria-live="polite">
              <h3>Match preview</h3>
              <p className="leaderboard-win-preview">
                <strong>Difficulty {exampleRival.difficulty} adds {preview[0].rival} points on a win</strong>
                {preview.map(({ mode, win }) => <span key={mode}>{arenaModeLabels[mode]} {win}</span>)}
              </p>
              <p className="leaderboard-loss-preview">
                <strong>Difficulty {exampleRival.difficulty} adds {preview[0].loss - weights.match} points on a loss</strong>
                {preview.map(({ mode, loss }) => <span key={mode}>{arenaModeLabels[mode]} {loss}</span>)}
              </p>
              {lossPaysMore(weights) && <p role="status">With these rates, some losses pay more than a win against the same rival.</p>}
            </div>
          )}
        </div>
      </div>
      <p>Publishing recalculates bonuses for recorded results. Set a loss bonus to 0 to turn it off.
        Difficulty edits apply immediately. Completed matches keep their recorded difficulty. Fighters keep stripe points after promotion and earn technique bonuses at 5 and 50 clean reps.</p>
    </section>
  );
}
