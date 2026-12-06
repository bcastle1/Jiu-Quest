import { useId } from 'react';
import {
  ATHLETE_BEARDS, ATHLETE_FACES, ATHLETE_HAIRS, ATHLETE_HAIR_COLORS, ATHLETE_HEAD_FIELDS,
  athleteFace, athleteHeadOf, hasRenderedHair, usesPresetHair,
} from '../unreal/athleteHeadOptions.js';
import { athleteHairThumb, athleteHeadThumb } from '../unreal/athleteHeads.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import './AthleteHeadPicker.css';

const hairOptions = ATHLETE_HAIRS.map((hair) => {
  const wearers = ATHLETE_FACES.filter(face => (face.nativeHair ?? face.base?.hair) === hair.id).map(face => face.label);
  return { ...hair, detail: wearers.join(' and ') };
});

// A row of buttons with a small picture each: the faces, or the hairstyles.
function PictureChoice({ label, part, options, value, thumb, onChoose }) {
  return (
    <div className="athlete-head-group" role="group" aria-label={label} data-part={part}>
      <span className="athlete-head-label">{label}</span>
      <div className="athlete-head-options">
        {options.map((option) => {
          const picture = thumb(option.id);
          return (
            <button
              key={option.id}
              type="button"
              className={value === option.id ? 'active' : ''}
              aria-pressed={value === option.id}
              aria-label={part === 'hair' ? option.label : undefined}
              aria-description={part === 'hair' && option.detail ? `Worn by ${option.detail}` : undefined}
              data-option={option.id}
              onClick={() => onChoose(part, option.id)}
            >
              {picture && <img src={picture} alt="" width="128" height="128" loading="lazy" draggable={false} />}
              <strong>{option.label}</strong>
              {option.detail && <small>{option.detail}</small>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// The head of the Unreal athlete in the Fighter Creator: face, hairstyle, hair
// color and beard. The thumbnails combine the selected face and native
// hairstyle artwork. The stage and portraits follow the saved choices.
//
// Where the page is one column the stage has scrolled away by the time these
// buttons are reached, and the small pictures on them show neither the hair
// color nor the beard, so a copy of the athlete's head sits beside those two.
export default function AthleteHeadPicker({ fighter, belt = 'white', onChange }) {
  const head = athleteHeadOf(fighter);
  const face = athleteFace(head.face);
  const noteId = useId();
  const authored = usesPresetHair(fighter);
  const hair = authored ? face.nativeHair : head.hair;
  const canUseGroomColor = hair !== 'shaved' && (Boolean(face.nativeHair) || !hasRenderedHair(hair));
  const chosenColor = authored ? 'groom' : head.hairColor;
  const color = chosenColor === 'groom' && !canUseGroomColor ? 'black' : chosenColor;
  const choose = (part, id) => {
    if (part === 'hair' || part === 'hairColor') {
      onChange({
        athleteHairStyled: true,
        athleteHair: part === 'hair' ? id : hair,
        athleteHairColor: part === 'hairColor' ? id : chosenColor,
      });
    } else {
      onChange({ [ATHLETE_HEAD_FIELDS[part]]: id });
    }
  };
  const facePicker = <PictureChoice label="Face" part="face" options={ATHLETE_FACES} value={head.face} onChoose={choose} thumb={(id) => athleteHeadThumb(id, head.hair)} />;
  if (face.portrait && !face.front) return <div className="athlete-head-picker">{facePicker}</div>;
  // A shaved head without a beard has no hair to color. The color can still be
  // chosen: it is kept and shows as soon as there is hair or a beard.
  const colorUsed = hair !== 'shaved' || (!face.nativeHair && head.beard !== 'none');
  return (
    <div className="athlete-head-picker">
      {facePicker}
      <PictureChoice label="Hair" part="hair" options={hairOptions} value={hair} onChoose={choose} thumb={(id) => athleteHairThumb(head.face, id)} />
      {face.nativeHair && !authored && (
        <button type="button" className="secondary-button native-hair-reset" onClick={() => onChange({ athleteHairStyled: false })}>
          Restore {face.label}’s original hair
        </button>
      )}
      <div className="athlete-head-row">
        <span className="athlete-head-preview" aria-hidden="true">
          <UnrealAthlete fighter={fighter} belt={belt} />
        </span>
        <div className="swatch-row athlete-hair-colors" role="group" aria-label="Hair color" data-part="hairColor">
          <span>Hair Color</span>
          <div>
            {ATHLETE_HAIR_COLORS.map((swatch) => (
              <button
                key={swatch.id}
                type="button"
                className={`${color === swatch.id ? 'active ' : ''}swatch-color-${swatch.swatch.replace('#', '')}`.trim()}
                style={{ background: swatch.swatch }}
                onClick={() => choose('hairColor', swatch.id)}
                aria-label={`Hair color: ${swatch.label}`}
                aria-pressed={color === swatch.id}
                aria-describedby={colorUsed ? undefined : noteId}
                data-option={swatch.id}
              />
            ))}
          </div>
          {canUseGroomColor && (
            <button type="button" className="secondary-button groom-color-choice" data-option="groom"
              aria-label="Hair color: Original" aria-pressed={color === 'groom'}
              onClick={() => { if (!authored) choose('hairColor', 'groom'); }}>
              Original color
            </button>
          )}
          {!colorUsed && <small id={noteId}>{face.nativeHair ? 'Shows once you add hair.' : 'Shows once you add hair or a beard.'}</small>}
        </div>
        {!face.nativeHair && <div className="athlete-head-group athlete-beards" role="group" aria-label="Beard" data-part="beard">
          <span className="athlete-head-label">Beard</span>
          <div className="athlete-head-options text-only">
            {ATHLETE_BEARDS.map((beard) => (
              <button
                key={beard.id}
                type="button"
                className={head.beard === beard.id ? 'active' : ''}
                aria-pressed={head.beard === beard.id}
                data-option={beard.id}
                onClick={() => choose('beard', beard.id)}
              >
                <strong>{beard.label}</strong>
              </button>
            ))}
          </div>
        </div>}
      </div>
    </div>
  );
}
