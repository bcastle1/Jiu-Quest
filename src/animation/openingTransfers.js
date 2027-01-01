import { openingDownloadMB } from './openingDownload.js';

// Count each response body once, before Three.js processes the model and
// before the optional study parts are decompressed. Until every dependency
// has a size, keep the same conservative estimate as the confirmation.
export function openingTransfers(signal, onProgress) {
  const files = [];
  let discovered = false;
  function report(complete = false) {
    if (signal.aborted || !onProgress) return;
    const loaded = files.reduce((sum, file) => sum + file.loaded, 0);
    const estimated = !complete && (!discovered || files.some(file => !file.size));
    const expected = files.reduce((sum, file) => sum + file.size, 0);
    const total = estimated ? Math.max(openingDownloadMB * 1_000_000, loaded) : expected;
    onProgress({ loaded, total, estimated, complete });
  }
  async function download(url, byteLength = 0) {
    signal.throwIfAborted();
    const file = { loaded: 0, size: byteLength };
    files.push(file);
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error('3D opening could not be loaded');
    // Fetch delivers decoded bytes. A compressed response's Content-Length
    // measures a different stream, so prefer the GLB manifest where possible.
    if (!byteLength && !response.headers.get('Content-Encoding')) {
      file.size = Number(response.headers.get('Content-Length')) || 0;
    }
    report();
    const stream = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        file.loaded += chunk.byteLength;
        if (file.loaded > file.size) file.size = 0;
        report();
        controller.enqueue(chunk);
      },
      flush() {
        if (byteLength && byteLength !== file.loaded) throw new Error('Incomplete 3D opening asset');
        file.size = file.loaded;
        report();
      },
    }), { signal });
    return new Response(stream, { headers: response.headers });
  }
  report();
  return {
    download,
    discovered() { discovered = true; report(); },
    complete() { report(true); },
  };
}

// The personalized GLB is a small JSON wrapper. Its external buffers and
// textures account for most of the transfer. Embedded image views are
// already counted in their buffers, as are all assets in the classic GLB.
export async function openingResources(bytes, url, download) {
  const length = new DataView(bytes).getUint32(12, true);
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)));
  const resources = new Map();
  for (const item of [...manifest.buffers, ...(manifest.images ?? [])]) {
    if (!item.uri || item.uri.startsWith('data:')) continue;
    const href = new URL(item.uri, url).href;
    if (!resources.has(href)) resources.set(href, item.byteLength);
  }
  return Promise.all([...resources].map(async ([href, size]) => {
    const response = await download(href, size);
    return [href, await response.blob()];
  }));
}
