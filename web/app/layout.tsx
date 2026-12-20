import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ChunkErrorReload } from './components/ChunkErrorReload';
import { getApiVersion } from './lib/api';
import './globals.css';

export const metadata: Metadata = {
  title: 'Notes',
  icons: { icon: '/icon.svg' },
};

// Render on every request. A page built in advance would freeze the note list
// and the version numbers at build time.
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const webVersion = process.env.APP_VERSION || 'dev';
  const apiVersion = await getApiVersion();

  return (
    <html lang="en">
      <body>
        <ChunkErrorReload />
        <main>{children}</main>
        {/* Shows which versions are serving during a deploy. */}
        <footer>
          web v{webVersion} · api {apiVersion ? `v${apiVersion}` : 'unavailable'}
        </footer>
      </body>
    </html>
  );
}
