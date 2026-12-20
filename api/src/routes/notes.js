import { Router } from 'express';
import { prisma } from '../lib/db.js';

const MAX_TITLE = 200;
const MAX_CONTENT = 10_000;

export const notesRouter = Router();

// Express 5 forwards rejected promises to the error handler, so the async
// handlers below need no try/catch.

// GET /api/notes - newest first
notesRouter.get('/', async (req, res) => {
  const notes = await prisma.note.findMany({ orderBy: { createdAt: 'desc' } });
  res.json(notes);
});

// POST /api/notes - body: { title, content }
notesRouter.post('/', async (req, res) => {
  const title = cleanText(req.body?.title);
  const content = cleanText(req.body?.content);

  const errors = [];
  if (!title) errors.push('title is required');
  if (!content) errors.push('content is required');
  if (title.length > MAX_TITLE) errors.push(`title must be at most ${MAX_TITLE} characters`);
  if (content.length > MAX_CONTENT) errors.push(`content must be at most ${MAX_CONTENT} characters`);
  if (errors.length > 0) {
    return res.status(400).json({ error: errors.join(', ') });
  }

  const note = await prisma.note.create({ data: { title, content } });
  res.status(201).json(note);
});

// DELETE /api/notes/:id
notesRouter.delete('/:id', async (req, res) => {
  // deleteMany returns a count instead of throwing when nothing matches.
  const { count } = await prisma.note.deleteMany({ where: { id: req.params.id } });
  if (count === 0) return res.status(404).json({ error: 'note not found' });
  res.status(204).end();
});

// Anything that is not a string counts as empty.
function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}
