'use client';

import { useEffect } from 'react';
import { isChunkLoadError, reloadForNewVersion } from './lib/chunkReload';

// Shown when rendering a page fails.
export default function ErrorPage({ error }: { error: Error }) {
  useEffect(() => {
    if (isChunkLoadError(error)) reloadForNewVersion();
  }, [error]);

  return (
    <div className="notice" role="alert">
      <p>This page could not be loaded.</p>
      <button type="button" onClick={() => window.location.reload()}>
        Reload page
      </button>
    </div>
  );
}
