import { useEffect, useRef } from 'react';
import { Trophy, X } from 'lucide-react';
import { arenaModeLabels } from '../arenaModes.js';
import { minRivalDifficulty, rivalLossStep } from '../rivalDifficulty.js';

const number = new Intl.NumberFormat('en-US').format;
const signed = new Intl.NumberFormat('en-US', { signDisplay: 'always' }).format;
const labels = {
  match: 'Completed match', win: 'Win bonus', rival: 'Rival difficulty',
  belt: 'Belt promotion', stripe: 'New stripes',
};

function RivalMath({ difficulty, outcome, count }) {
  if (difficulty == null) return <dd className="arena-rival-math">Unrated rivals earn no difficulty bonus.</dd>;
  const levels = difficulty - minRivalDifficulty;
  return (
    <dd className="arena-rival-math">
      {difficulty} − {minRivalDifficulty} = {levels} {levels === 1 ? 'level' : 'levels'} above the minimum.{' '}
      {outcome === 'win' ? 'Every level counts on a win.'
        : `Losses count full groups of ${rivalLossStep}, rounded down to ${count} ${count === 1 ? 'group' : 'groups'}.`}
    </dd>
  );
}

export default function ArenaPointsDialog({ breakdown, earned, secondsLeft, onClose }) {
  const dialog = useRef(null);
  const { outcome, opponent, mode, difficulty, lines, total } = breakdown;
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);
  return (
    <dialog className="score-breakdown arena-points-dialog" aria-labelledby="arena-points-title" ref={dialog}
      onClose={onClose} onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}>
      <div className="score-heading">
        <Trophy size={24} aria-hidden="true" />
        <h2 id="arena-points-title">{outcome === 'win' ? 'Win' : 'Loss'} breakdown</h2>
        <button type="button" aria-label="Close points breakdown" onClick={() => dialog.current.close()}>
          <X size={21} aria-hidden="true" />
        </button>
      </div>
      <div className="score-groups">
        <div className="arena-points-rival">
          <bdi>{opponent}</bdi>
          <span>{difficulty == null ? 'Unrated' : `Difficulty ${difficulty}`} · {arenaModeLabels[mode]}</span>
        </div>
        <div className="score-group">
          <dl>
            {lines.map(({ key, count, rate, amount }) => (
              <div key={key} data-factor={key} className={amount ? 'earned' : undefined}>
                <dt>{key === 'mode' ? `${arenaModeLabels[mode]} mode` : labels[key]}</dt>
                <dd>
                  <span className="score-math">{number(count)} × {number(rate)}</span>
                  <span className="score-value">{signed(amount)}</span>
                </dd>
                {key === 'rival' && <RivalMath difficulty={difficulty} outcome={outcome} count={count} />}
              </div>
            ))}
          </dl>
        </div>
        {secondsLeft != null && <p role="timer">Technique timer running · {secondsLeft}s left</p>}
      </div>
      <div className="score-total">
        {earned ? 'Points earned' : 'Projected total'}
        <strong>{signed(total)} {total === 1 ? 'point' : 'points'}</strong>
      </div>
    </dialog>
  );
}
