import { useCallback, useEffect, useRef, useState } from 'react';
import { exchangeCall } from '../arena/matchCalls.js';
import { announcerOn, playAnnouncement, saveAnnouncerSetting } from './matchAnnouncer.js';

export function useMatchAnnouncer(inArena, { active, phase, result }) {
  const inMatch = inArena && active;
  const previousSignal = useRef(null);
  const [enabled, setVoice] = useState(announcerOn);
  const [blocked, setBlocked] = useState(null);
  const stop = useRef(null);

  const dismiss = useCallback(() => {
    stop.current?.();
    stop.current = null;
    setBlocked(null);
  }, []);

  useEffect(() => () => stop.current?.(), []);

  const announce = useCallback(call => {
    dismiss();
    if (!enabled || !call) return;
    const retry = () => setBlocked(call);
    const audio = new Audio();
    audio.preload = 'none';
    audio.src = call.src;
    stop.current = playAnnouncement(audio, call.text, call.useDevice, retry, window, call.following);
  }, [dismiss, enabled]);

  // Announce only a newly settled exchange. Remember it even while muted
  // or away, since the same result stays on the mat during the next choice.
  useEffect(() => {
    const signal = result?.animationSignal;
    const fresh = signal && previousSignal.current !== signal;
    previousSignal.current = signal;
    if (!inMatch) dismiss();
    else if (fresh && phase === 'result') announce(exchangeCall(result));
  }, [inMatch, phase, result, announce, dismiss]);

  function setEnabled(next) {
    if (!next) dismiss();
    setVoice(next);
    saveAnnouncerSetting(next);
  }

  // Introductions still start directly from the match-start button press.
  return { enabled, setEnabled, introduce: announce, retry: inMatch && blocked ? () => announce(blocked) : null };
}
