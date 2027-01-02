import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  ATHLETE_FACES, ATHLETE_HAIR_COLORS,
  athleteFace, athleteHairsForFace, athleteHeadFields, athleteHeadOf, canUsePresetHair, hasRenderedHair, usesPresetHair,
} from '../unreal/athleteHeadOptions.js';
import { athleteBaseUrl, athleteHairThumb, athleteHeadThumb } from '../unreal/athleteHeads.js';
import { shavedCrownBottom, shavedCrownFace, shavedThumbnailField } from '../unreal/shavedCrown.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import { hasFeminineBody } from '../unreal/athleteBody.js';
import { FACIAL_HAIR_STYLES, selectedFacialHair } from '../unreal/facialHair.js';
import './AthleteHeadPicker.css';

function HeadSection({ label, part, startCollapsed, thumbnail, selection, children }) {
  const [open, setOpen] = useState(!startCollapsed);
  return (
    <details className="athlete-head-section" data-part={part} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <span className="athlete-head-label">{label}</span>
        {(part === 'beard' || !open) && thumbnail}
        {selection && <span className="head-choice-name">{selection}</span>}
        <span className="head-choice-action"><span>Collapse</span><span>Expand</span><ChevronDown size={18} aria-hidden="true" /></span>
      </summary>
      {children}
    </details>
  );
}

// The original two faces have only tight square crops. Use the front camera
// for those and for the preset whose authored fade differs from the shared cut.
function FacePicture({ option, thumbnail }) {
  const [failed, setFailed] = useState(false);
  const studio = !failed && (option.base || option.id === 'omari') && athleteBaseUrl(option.id);
  if (!studio) return <img src={thumbnail} alt="" width="144" height="144" loading="lazy" draggable={false} />;
  return <span className="face-choice-frame">
    <img src={studio} alt="" width="900" height="1760" loading="lazy" draggable={false} onError={() => setFailed(true)} />
  </span>;
}

// A row of buttons with a small picture each: the faces, or the hairstyles.
function PictureChoice({ label, part, options, value, thumb, thumbnail, onChoose, face, startCollapsed, children }) {
  const filterId = useId();
  const crown = face && shavedCrownFace(`${face}/shaved`);
  const selected = options.find(option => option.id === value);
  return (
    <HeadSection label={label} part={part} startCollapsed={startCollapsed} thumbnail={thumbnail}
      selection={part === 'hair' ? selected?.label : undefined}>
      {crown && <svg width="0" height="0" style={{ position: 'absolute', pointerEvents: 'none' }} aria-hidden="true">
        <filter id={filterId} x="0" y="0" width="1" height="1" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
          <feImage href={shavedThumbnailField(crown)} x="0" y="0" width="1" height="1" result="map" />
          <feDisplacementMap in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="G" scale={72 / 324} result="fit" />
          <feConvolveMatrix in="fit" x=".2" y="0" width=".6" height={shavedCrownBottom(crown) / 324}
            order="3" kernelMatrix="1 2 1 2 10 2 1 2 1" result="crown" />
          <feMerge><feMergeNode in="SourceGraphic" /><feMergeNode in="crown" /></feMerge>
        </filter>
      </svg>}
      <div className="athlete-head-options" role="group" aria-label={label}>
        {options.map((option, index) => {
          const picture = thumb(option.id);
          return (
            <button
              key={option.id}
              type="button"
              className={value === option.id ? 'active' : ''}
              aria-pressed={value === option.id}
              aria-label={part === 'face' ? `Face ${index + 1}` : undefined}
              data-option={option.id}
              onClick={() => onChoose(part, option.id)}
            >
              {part === 'face' ? <FacePicture option={option} thumbnail={picture} /> : picture && <img src={picture} alt="" width="128" height="128" loading="lazy" draggable={false}
                style={crown && option.id === 'shaved' ? { filter: `url("#${filterId}")` } : undefined} />}
              {part === 'hair' && <strong>{option.label}</strong>}
            </button>
          );
        })}
      </div>
      {children}
    </HeadSection>
  );
}

// The head of the Unreal athlete in the Fighter Creator: face, hairstyle, hair
// color and beard. The Face row shows each fighter's native portrait. The
// Hair row previews each cut on the selected face.
//
// All three collapsed sections show the current fighter, including skin tone and facial hair.
export default function AthleteHeadPicker({ fighter, belt = 'white', onChange, startCollapsed = false }) {
  const head = athleteHeadOf(fighter);
  const face = athleteFace(head.face);
  const noteId = useId();
  const authored = usesPresetHair(fighter);
  const hair = authored ? face.nativeHair : head.hair;
  const canUseGroomColor = hair !== 'shaved' && (Boolean(face.nativeHair) || !hasRenderedHair(hair));
  const chosenColor = authored ? 'groom' : head.hairColor;
  const facialHair = selectedFacialHair(fighter) ?? (face.nativeHair ? 'original' : head.beard);
  const beardChoices = face.nativeHair ? [{ id: 'original', label: 'Original' }, ...FACIAL_HAIR_STYLES] : FACIAL_HAIR_STYLES;
  const color = chosenColor === 'groom' && !canUseGroomColor ? 'black' : chosenColor;
  const choose = (part, id) => {
    if (part === 'hair' || part === 'hairColor') {
      onChange({
        athleteHairStyled: true,
        athleteHair: part === 'hair' ? id : hair,
        athleteHairColor: part === 'hairColor' ? id : chosenColor,
      });
    } else {
      onChange(athleteHeadFields({ ...fighter, athleteFace: id }));
    }
  };
  const portrait = <UnrealAthlete fighter={fighter} belt={belt} />;
  const thumbnail = <span className="head-choice-preview" aria-hidden="true">{portrait}</span>;
  const facePicker = <PictureChoice label="Face" part="face" startCollapsed={startCollapsed} options={ATHLETE_FACES} value={head.face} onChoose={choose} thumb={athleteHeadThumb} thumbnail={thumbnail} />;
  if (face.portrait && !face.front) return <div className="athlete-head-picker">{facePicker}</div>;
  // A shaved head without a beard has no hair to color. The color can still be
  // chosen: it is kept and shows as soon as there is hair or a beard.
  const colorUsed = hair !== 'shaved' || (!face.nativeHair && head.beard !== 'none');
  const preview = <span className="athlete-head-preview" aria-hidden="true">{portrait}</span>;
  return (
    <div className="athlete-head-picker">
      {facePicker}
      <PictureChoice label="Hair" part="hair" startCollapsed={startCollapsed} face={head.face} options={athleteHairsForFace(face.id)} value={hair} onChoose={choose} thumb={(id) => athleteHairThumb(head.face, id)} thumbnail={thumbnail}>
        {canUsePresetHair(face) && !authored && (
          <button type="button" className="secondary-button native-hair-reset" onClick={() => onChange({ athleteHairStyled: false })}>
            Restore original hairstyle
          </button>
        )}
      </PictureChoice>
      <div className="athlete-head-row">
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
        {hasFeminineBody(face.id) ? preview : (
          <HeadSection label="Facial hair" part="beard" startCollapsed={startCollapsed} thumbnail={preview}
            selection={beardChoices.find(option => option.id === facialHair)?.label}>
            <div className="athlete-head-group athlete-beards" role="group" aria-label="Facial hair">
              <div className="athlete-head-options text-only">
                {beardChoices.map((beard) => (
                  <button
                    key={beard.id}
                    type="button"
                    className={facialHair === beard.id ? 'active' : ''}
                    aria-pressed={facialHair === beard.id}
                    data-option={beard.id}
                    onClick={() => onChange({ athleteFacialHair: beard.id === 'original' ? null : beard.id, athleteBeard: beard.id === 'stubble' ? 'stubble' : 'none' })}
                  >
                    <strong>{beard.label}</strong>
                  </button>
                ))}
              </div>
            </div>
          </HeadSection>
        )}
      </div>
    </div>
  );
}
