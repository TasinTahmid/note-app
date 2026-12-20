'use client';

import { useEffect } from 'react';
import { isChunkLoadError, reloadForNewVersion } from '../lib/chunkReload';

// Catches chunk errors that happen outside rendering (see chunkReload.ts).
// Errors during rendering end up in error.tsx instead.
export function ChunkErrorReload() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      if (isChunkLoadError(event.error)) reloadForNewVersion();
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      if (isChunkLoadError(event.reason)) reloadForNewVersion();
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  return null;
}
