import { get, put, BlobPreconditionFailedError } from '@vercel/blob';

const path = 'move-availability.json';

export async function readSettings() {
  const file = await get(path, { access: 'private', useCache: false });
  if (!file) return { snapshot: { availability: {}, version: 0 } };
  const snapshot = await new Response(file.stream).json();
  if (!Number.isSafeInteger(snapshot.version) || !snapshot.availability || !file.blob.etag) throw new Error('Invalid settings');
  return { snapshot, etag: file.blob.etag };
}

export async function writeSettings(snapshot, etag) {
  try {
    await put(path, JSON.stringify(snapshot), {
      access: 'private', contentType: 'application/json', addRandomSuffix: false,
      ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }),
    });
    return true;
  } catch (err) {
    if (err instanceof BlobPreconditionFailedError || (!etag && /already exists/i.test(err.message))) return false;
    throw err;
  }
}
