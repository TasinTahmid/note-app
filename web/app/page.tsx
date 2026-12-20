import { AddNoteForm } from './components/AddNoteForm';
import { DeleteNoteButton } from './components/DeleteNoteButton';
import { ExportPanel } from './components/ExportPanel';
import { getNotes } from './lib/api';

// Formatted on the server with a fixed time zone, so the output does not depend
// on where the container runs.
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

// Server Component: runs in the web container for every request.
export default async function HomePage() {
  const notes = await getNotes();

  return (
    <>
      <h1>Notes</h1>
      <AddNoteForm />
      <ExportPanel />

      {notes === null && (
        <p className="notice" role="alert">
          Notes could not be loaded. Reload the page to try again.
        </p>
      )}
      {notes?.length === 0 && <p className="muted">No notes yet. Add your first one above.</p>}
      {notes && notes.length > 0 && (
        <ul className="notes">
          {notes.map((note) => (
            <li key={note.id}>
              <div className="note-body">
                <h2>{note.title}</h2>
                <p>{note.content}</p>
                <time dateTime={note.createdAt}>{dateFormat.format(new Date(note.createdAt))} UTC</time>
              </div>
              <DeleteNoteButton id={note.id} title={note.title} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
