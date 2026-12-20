'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

export function AddNoteForm() {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setSaving(true);
    setError('');

    try {
      // Relative path: the ALB (locally nginx) sends /api/* to the api service.
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: data.get('title'), content: data.get('content') }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(body?.error ?? 'The note was not saved. Try again.');
        return;
      }
      form.reset();
      router.refresh(); // re-runs the Server Component, which fetches the new list
    } catch {
      setError('The server could not be reached. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="note-form" onSubmit={handleSubmit}>
      <label htmlFor="title">Title</label>
      <input id="title" name="title" maxLength={200} required />
      <label htmlFor="content">Content</label>
      <textarea id="content" name="content" rows={4} maxLength={10000} required />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary" disabled={saving}>
        {saving ? 'Adding…' : 'Add note'}
      </button>
    </form>
  );
}
