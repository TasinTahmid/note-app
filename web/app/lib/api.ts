// Server-side calls to the api. Only import this from Server Components.
// The browser never uses API_INTERNAL_URL: it calls the relative path /api/...

export type Note = {
  id: string;
  title: string;
  content: string;
  createdAt: string;
};

// Returns null when the api cannot answer, so the page still renders.
async function getJson<T>(path: string): Promise<T | null> {
  try {
    // Read at runtime, not at build time: the same image runs locally and on ECS.
    const baseUrl = process.env.API_INTERNAL_URL;
    if (!baseUrl) throw new Error('API_INTERNAL_URL is not set');

    const res = await fetch(`${baseUrl}${path}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`api answered ${res.status}`);
    return (await res.json()) as T;
  } catch (err) {
    console.error(
      JSON.stringify({
        time: new Date().toISOString(),
        level: 'error',
        service: 'web',
        version: process.env.APP_VERSION || 'dev',
        msg: 'api request failed',
        path,
        err: String(err),
      }),
    );
    return null;
  }
}

export const getNotes = () => getJson<Note[]>('/api/notes');

export async function getApiVersion(): Promise<string | null> {
  const health = await getJson<{ version: string }>('/api/health');
  return health?.version ?? null;
}
