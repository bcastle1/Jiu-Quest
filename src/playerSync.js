import { withMatch } from './arena/matchSave.js';

// A queue belongs to one authenticated session. Keep only the latest edit
// while a write is in flight, and never overwrite another device's version.
export function playerSync({ version, saved, match, write, report }) {
  let latest = saved;
  let last = saved && JSON.stringify(saved);
  let lastMatch = match;
  let pending, timer, failure;
  const changed = () => latest && (lastMatch !== match || last !== JSON.stringify(latest));
  function flush() {
    clearTimeout(timer);
    if (pending) return pending;
    if (!changed()) return Promise.resolve();
    pending = (async () => {
      try {
        while (changed()) {
          const roster = latest, checkpoint = match;
          const next = await write({ progress: withMatch(roster, checkpoint), version });
          if (next.version !== version + 1) throw new Error('Save could not be verified.');
          version = next.version;
          last = JSON.stringify(roster);
          lastMatch = checkpoint;
        }
        failure = null;
        report('Progress saved to your account.');
      } catch (error) {
        failure = error;
        report('Progress has not synced.', error);
      } finally {
        pending = null;
      }
    })();
    return pending;
  }
  return {
    update(progress) {
      latest = progress;
      if (failure || (!pending && !changed())) return;
      report('Saving progress…');
      clearTimeout(timer);
      timer = setTimeout(flush, 350);
    },
    updateMatch(next, running) {
      if (JSON.stringify(match) === JSON.stringify(next)) return;
      const tick = match && next && match.writer === next.writer &&
        next.combat.phase === 'ordering' && match.combat.phase === 'ordering' &&
        match.combat.order === next.combat.order && match.combat.npc === next.combat.npc &&
        match.combat.arenaMode === next.combat.arenaMode &&
        match.combat.orderDurationMs === next.combat.orderDurationMs;
      // One backup per displayed second. Some browsers can close without a
      // final pagehide. Pauses and step edits still send the precise clock.
      if (running && tick && next.combat.secondsLeft === match.combat.secondsLeft) return;
      match = next;
      if (failure || pending) return;
      if (!tick) report('Saving progress…');
      // Finish staging the fighter record from this React commit before
      // clearing a finished match. Never wait for the normal edit debounce.
      queueMicrotask(() => { if (!failure) flush(); });
    },
    flush,
    get match() { return match; },
    get matchChanged() { return lastMatch !== match; },
    get rosterChanged() { return last !== JSON.stringify(latest); },
    get progress() { return latest; },
    get version() { return version; },
    get error() { return failure; },
    get dirty() { return Boolean(pending || changed()); },
  };
}
