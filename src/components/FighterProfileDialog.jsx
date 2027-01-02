import { useEffect, useRef } from 'react';
import { Award, BookOpen, X } from 'lucide-react';
import { allMoves } from '../data/curriculum.js';
import { formatWinRate } from '../matchRecord.js';
import { UnrealAthleteStage } from './UnrealAthlete.jsx';
import './FighterProfileDialog.css';

const number = new Intl.NumberFormat('en-US').format;

function ModeRecord({ mode, label, record }) {
  return (
    <div>
      <h3>{label}</h3>
      <dl aria-label={`${label} record`}>
        <div data-stat={`${mode}Wins`}><dt>Wins</dt><dd>{number(record.wins)}</dd></div>
        <div data-stat={`${mode}Losses`}><dt>Losses</dt><dd>{number(record.losses)}</dd></div>
        <div data-stat={`${mode}WinRate`}><dt>Win rate</dt><dd>{formatWinRate(record)}</dd></div>
      </dl>
    </div>
  );
}

function Techniques({ moves, mastered = false }) {
  if (!moves.length) return null;
  const Icon = mastered ? Award : BookOpen;
  return (
    <div className="fighter-skill-group" data-mastery={mastered}>
      <h3><Icon size={17} aria-hidden="true" />{mastered ? 'Mastered' : 'Learned'}
        <span>{mastered ? '50 reps' : '5–49 reps'}</span>
      </h3>
      <ul>
        {moves.map(({ id, name, reps }) => (
          <li key={id} data-technique={id} data-level={mastered ? 'mastered' : 'learned'}>
            <span>{name}</span>
            <span className="fighter-reps">{reps} reps</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function FighterProfileDialog({ row, rank, score, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  const { character, place, primaryName, secondaryName, portrait, belt, matches, wins, profile, records } = row;
  const { giTop, giPants, emblem, cleanReps, techniques } = profile;
  const fighter = { ...portrait, name: character, giTop, giPants, emblem };
  // Use the curriculum for display names. A mastered move counts toward
  // total learned techniques but occupies only one row in the profile.
  const skills = allMoves.filter(move => techniques[move.id] >= 5)
    .map(({ id, name }) => ({ id, name, reps: techniques[id] }))
    .sort((a, b) => b.reps - a.reps || a.name.localeCompare(b.name));
  const mastered = skills.filter(move => move.reps >= 50);
  const stats = [
    ['matches', 'Matches', number(matches)], ['winRate', 'Win rate', matches ? Math.round(100 * wins / matches) + '%' : '—'],
    ['wins', 'Wins', number(wins)], ['losses', 'Losses', number(matches - wins)],
    ['learned', 'Learned', skills.length], ['mastered', 'Mastered', mastered.length],
    ['cleanReps', 'Clean reps', number(cleanReps)],
  ];

  return (
    <dialog className="fighter-profile-dialog" ref={dialog} aria-labelledby="fighter-profile-title" onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}>
      <div className="fighter-profile-header">
        <div id="fighter-profile-title">
          <span>Fighter profile · {place ? '#' + number(place) : 'Unranked'}</span>
          <bdi>{primaryName}</bdi>
          {secondaryName && <bdi className="fighter-profile-player">{secondaryName}</bdi>}
        </div>
        <button type="button" aria-label="Close fighter profile" onClick={() => dialog.current.close()}>
          <X size={21} aria-hidden="true" />
        </button>
      </div>
      <div className="fighter-profile-body">
        <UnrealAthleteStage fighter={fighter} beltStatus={{ belt, stripes: row.stripes }} className="fighter-profile-figure"
          auraColor={belt === 'blue' ? '#5496ed' : '#e8c27a'} handsOnHips />
        <div className="fighter-profile-stats">
          <div className="fighter-profile-rank">
            {rank}<span className="fighter-profile-score">{score}</span>
          </div>
          <dl aria-label="Overall stats">
            {stats.map(([key, label, value]) => (
              <div key={key} data-stat={key}><dt>{label}</dt><dd>{value}</dd></div>
            ))}
          </dl>
        </div>
        {records && <div className="fighter-profile-records">
          <ModeRecord mode="academy" label="Academy" record={records.academy} />
          <ModeRecord mode="tournament" label="Tournament" record={records.tournament} />
        </div>}
        <div className="fighter-profile-skills" role="region" aria-label="Techniques" tabIndex={0}>
          <Techniques moves={mastered} mastered />
          <Techniques moves={skills.filter(move => move.reps < 50)} />
          {!skills.length && <p>No techniques learned yet. A technique is learned at 5 clean reps and mastered at 50.</p>}
          <p className="fighter-profile-note">Training includes starter skills. The match record and score exclude starter credits.</p>
        </div>
      </div>
    </dialog>
  );
}
