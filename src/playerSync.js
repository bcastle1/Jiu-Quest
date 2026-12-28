// A queue belongs to one authenticated session. Keep only the latest edit
// while a write is in flight, and never overwrite another device's version.
export function playerSync({ version, saved, write, report }) {
  let latest = saved;
  let last = saved && JSON.stringify(saved);
  let pending, timer, failure;
  function flush() {
    clearTimeout(timer);
    if (pending) return pending;
    if (!latest || last === JSON.stringify(latest)) return Promise.resolve();
    pending = (async () => {
      try {
        while (last !== JSON.stringify(latest)) {
          const progress = latest;
          const next = await write({ progress, version });
          if (next.version !== version + 1) throw new Error('Save could not be verified.');
          version = next.version;
          last = JSON.stringify(progress);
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
      if (failure || (!pending && last === JSON.stringify(latest))) return;
      report('Saving progress…');
      clearTimeout(timer);
      timer = setTimeout(flush, 350);
    },
    flush,
    get progress() { return latest; },
    get version() { return version; },
    get error() { return failure; },
    get dirty() { return Boolean(pending || (latest && last !== JSON.stringify(latest))); },
  };
}
