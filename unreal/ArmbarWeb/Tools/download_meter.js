// Inlined before the external scripts so the first worker messages aren't lost.
// The engine's own startup bar also includes compilation and level preparation.
(() => {
  const bar = document.getElementById('download-meter');
  const label = document.getElementById('download-label');
  const percent = document.getElementById('download-percent');
  const amount = document.getElementById('download-amount');
  const remaining = document.getElementById('download-left');
  const cache = document.getElementById('download-cache');
  const mb = bytes => (bytes / 1e6).toFixed(1);
  const received = new Map();
  let files, picked = false;

  function render() {
    if (!files) return;
    let total = 0, loaded = 0, cached = 0;
    for (const [url, file] of files) {
      const size = file.br || file.size;
      total += size;
      const record = received.get(url);
      if (!record) continue;
      // Older installed workers report only decoded module bytes. Prefer the
      // compressed byte count as soon as the new worker supplies it.
      const bytes = Math.min(size, record.packed ?? Math.round(size * record.decoded / file.size));
      loaded += bytes;
      if (record.cached) cached += bytes;
    }
    if (!total) return;
    const left = total - loaded;
    const complete = picked && !left;
    const value = complete ? 1 : Math.min(0.999, loaded / total);
    const text = Math.floor(value * 100) + '%';
    label.textContent = complete ? 'Preparing animation…' : 'Downloading 3D animation';
    bar.value = value;
    percent.textContent = text;
    amount.textContent = mb(loaded - cached) + ' MB downloaded';
    remaining.textContent = (left && left < 50000 ? '<0.1' : mb(left)) + ' MB left';
    cache.hidden = !cached;
    cache.textContent = mb(cached) + ' MB from this browser’s cache';
    bar.setAttribute('aria-valuetext', text + ', ' + amount.textContent + ', ' + remaining.textContent);
  }

  // The loader adds the shaders for the selected graphics tier once it knows
  // the device. Use the same set, excluding late and optional files.
  window.jqDownloadFiles = (byUrl, tierChosen) => {
    files = byUrl;
    picked = tierChosen;
    render();
  };
  navigator.serviceWorker?.addEventListener('message', ({ data }) => {
    if (data?.type !== 'progress' && data?.type !== 'packed-progress') return;
    if (!Number.isFinite(data.loaded) || data.loaded < 0) return;
    // Absolute counts keep retries and repeated cache reads from adding bytes.
    const record = received.get(data.url) ?? { decoded: 0, cached: data.cached };
    if (data.type === 'packed-progress') record.packed = Math.max(record.packed || 0, data.loaded);
    else record.decoded = Math.max(record.decoded, data.loaded);
    received.set(data.url, record);
    if (files?.has(data.url)) render();
  });
})();
