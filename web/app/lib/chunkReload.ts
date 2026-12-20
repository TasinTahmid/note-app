// Version skew: a page opened before a web deploy still points at the JS files
// (chunks) of the old build. The new containers only have the new files, so
// loading an old chunk fails with a ChunkLoadError. A full page reload fetches
// fresh HTML that points at the new files.

const STORAGE_KEY = 'chunk-reload-at';
const MIN_INTERVAL_MS = 30_000;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'ChunkLoadError' || /loading (css )?chunk/i.test(error.message);
}

// Returns false if we already reloaded moments ago: then the file is really
// missing, and reloading again would loop forever.
export function reloadForNewVersion(): boolean {
  const last = Number(sessionStorage.getItem(STORAGE_KEY) ?? 0);
  if (Date.now() - last < MIN_INTERVAL_MS) return false;
  sessionStorage.setItem(STORAGE_KEY, String(Date.now()));
  window.location.reload();
  return true;
}
