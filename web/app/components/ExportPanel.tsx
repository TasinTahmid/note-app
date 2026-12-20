'use client';

import { useEffect, useState, type FormEvent } from 'react';

type Job = {
  id: string;
  status: 'pending' | 'processing' | 'done' | 'failed';
  rowCount: number | null;
  error: string | null;
};

// Saved in localStorage, so a page refresh keeps tracking the export.
type SavedExport = { jobId: string; from: string; to: string };

const STORAGE_KEY = 'export';
const POLL_MS = 5000;
const FAILURES_BEFORE_WARNING = 5;

function daysAgo(days: number) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function loadSaved(): SavedExport | null {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
  } catch {
    return null;
  }
}

// Browsers only offer crypto.randomUUID on https and localhost. An ALB without a
// certificate serves plain http, so build the UUID by hand there.
function newUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

export function ExportPanel() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [starting, setStarting] = useState(false);
  const [connectionLost, setConnectionLost] = useState(false);
  const [error, setError] = useState('');

  // localStorage and "today" only exist in the browser, so read them after the
  // first render. Otherwise the server HTML and the browser HTML could differ.
  useEffect(() => {
    const saved = loadSaved();
    setFrom(saved?.from ?? daysAgo(30));
    setTo(saved?.to ?? daysAgo(0));
    setJobId(saved?.jobId ?? null);
  }, []);

  // Poll until the job is finished.
  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;

    async function poll() {
      try {
        const res = await fetch(`/api/exports/${jobId}`, { signal: AbortSignal.timeout(POLL_MS) });
        if (cancelled) return;
        if (res.status === 404) {
          // For example after the local database was reset.
          localStorage.removeItem(STORAGE_KEY);
          setJobId(null);
          setConnectionLost(false);
          return;
        }
        if (!res.ok) throw new Error(`status ${res.status}`);
        const next: Job = await res.json();
        if (cancelled) return;
        failures = 0;
        setConnectionLost(false);
        setJob(next);
        if (next.status === 'done' || next.status === 'failed') return;
      } catch {
        if (cancelled) return;
        // A single failure is normal during a deploy, so retry quietly first.
        failures += 1;
        if (failures >= FAILURES_BEFORE_WARNING) setConnectionLost(true);
      }
      timer = setTimeout(poll, POLL_MS);
    }

    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  async function startExport() {
    setStarting(true);
    setError('');
    try {
      const res = await fetch('/api/exports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // If this request arrives twice, the api still creates only one job.
          'Idempotency-Key': newUuid(),
        },
        body: JSON.stringify({ from, to }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.jobId) {
        setError(body?.error ?? 'The export could not be started. Try again.');
        return;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ jobId: body.jobId, from, to }));
      setJob(null);
      setJobId(body.jobId);
    } catch {
      setError('The server could not be reached. Try again.');
    } finally {
      setStarting(false);
    }
  }

  async function download() {
    setError('');
    try {
      // Links expire after 10 minutes, so get a new one on every click.
      const res = await fetch(`/api/exports/${jobId}/download`);
      if (!res.ok) throw new Error(`status ${res.status}`);
      const { url } = await res.json();
      window.location.href = url;
    } catch {
      setError('The download could not be started. Try again.');
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    startExport();
  }

  const finished = job?.status === 'done' || job?.status === 'failed';
  const active = starting || (jobId !== null && !finished);

  return (
    <section className="export" aria-labelledby="export-title">
      <h2 id="export-title">Export as CSV</h2>
      <form onSubmit={handleSubmit}>
        <label>
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} disabled={active} required />
        </label>
        <label>
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} disabled={active} required />
        </label>
        <button type="submit" disabled={active}>
          Export
        </button>
      </form>

      {jobId && (
        <div className="export-status" role="status">
          {(!job || job.status === 'pending') && <p>Queued</p>}
          {job?.status === 'processing' && <p>Preparing…</p>}
          {job?.status === 'done' && (
            <>
              <p>
                Done: {job.rowCount} {job.rowCount === 1 ? 'note' : 'notes'}
              </p>
              <button type="button" className="primary" onClick={download}>
                Download
              </button>
            </>
          )}
          {job?.status === 'failed' && (
            <>
              <p className="error">Failed: {job.error}</p>
              <button type="button" onClick={startExport} disabled={starting}>
                Try again
              </button>
            </>
          )}
        </div>
      )}
      {connectionLost && (
        <p className="error" role="alert">
          The server is not answering. Still trying.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
