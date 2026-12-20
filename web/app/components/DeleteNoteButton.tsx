'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function DeleteNoteButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);

  async function handleClick() {
    setDeleting(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/notes/${id}`, { method: 'DELETE' });
      // 404 means it is already gone, which is what the user wanted.
      if (!res.ok && res.status !== 404) throw new Error(`status ${res.status}`);
      router.refresh(); // the button disappears together with the note
    } catch {
      setFailed(true);
      setDeleting(false);
    }
  }

  return (
    <div className="delete">
      <button type="button" onClick={handleClick} disabled={deleting} aria-label={`Delete ${title}`}>
        {deleting ? 'Deleting…' : 'Delete'}
      </button>
      {failed && (
        <span className="error" role="alert">
          Not deleted. Try again.
        </span>
      )}
    </div>
  );
}
