import { useCallback, useEffect, useRef, useState } from 'react';
import { announcerOn, playAnnouncement, saveAnnouncerSetting } from './matchAnnouncer.js';

export function useMatchAnnouncer(opening) {
  const [enabled, setVoice] = useState(announcerOn);
  const [blocked, setBlocked] = useState(null);
  const stop = useRef(null);

  const dismiss = useCallback(() => {
    stop.current?.();
    stop.current = null;
    setBlocked(null);
  }, []);

  useEffect(() => {
    if (!opening) dismiss();
  }, [opening, dismiss]);
  useEffect(() => () => stop.current?.(), []);

  // Start from the actual button press, including Open Arena on Overview.
  // Restoring a match or rendering its first exchange must never start audio.
  function introduce(call) {
    dismiss();
    if (!enabled) return;
    const retry = () => setBlocked(call);
    const audio = new Audio();
    audio.preload = 'none';
    audio.src = call.src;
    stop.current = playAnnouncement(audio, call.text, call.useDevice, retry);
  }

  function setEnabled(next) {
    if (!next) dismiss();
    setVoice(next);
    saveAnnouncerSetting(next);
  }

  return { enabled, setEnabled, introduce, retry: opening && blocked ? () => introduce(blocked) : null };
}
