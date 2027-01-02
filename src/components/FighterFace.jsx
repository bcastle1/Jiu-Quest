import { useEffect, useRef, useState } from 'react';
import { UserRound } from 'lucide-react';
import { athleteHeadPicture } from '../unreal/athleteHeads.js';
import { shavedCrownFace } from '../unreal/shavedCrown.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import './FighterFace.css';

export default function FighterFace({ portrait }) {
  const frame = useRef(null);
  const [nearby, setNearby] = useState(false);
  const picture = portrait && athleteHeadPicture(portrait);
  const preset = picture && !picture.head && !picture.hair && !portrait.athleteSkinTone
    && !portrait.athleteFacialHair && !shavedCrownFace(picture.key) && picture.base;
  // A native face needs just the studio base. Defer the extra custom layers
  // until the player scrolls near this row.
  useEffect(() => {
    if (!portrait || preset || nearby) return;
    if (!window.IntersectionObserver) return setNearby(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNearby(true);
    }, { rootMargin: '200px' });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [portrait, preset, nearby]);
  return (
    <span ref={frame} className="mini-portrait leaderboard-face" aria-hidden="true">
      <UserRound size={22} />
      {preset ? <img src={preset} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} />
        : nearby && <UnrealAthlete fighter={portrait} />}
    </span>
  );
}
