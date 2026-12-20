import { Router } from 'express';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { getDownloadUrl } from '../lib/s3.js';
import { sendExportMessage } from '../lib/sqs.js';

const MAX_RANGE_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const exportsRouter = Router();

// POST /api/exports - body: { from, to }, header: Idempotency-Key
// Only creates the job and queues it. The worker builds the CSV, so this
// request stays short and a deploy never has to wait for an export.
exportsRouter.post('/', async (req, res) => {
  const idempotencyKey = req.get('Idempotency-Key');
  if (!idempotencyKey || !UUID.test(idempotencyKey)) {
    return res.status(400).json({ error: 'Idempotency-Key header must be a UUID' });
  }

  const fromDate = parseDate(req.body?.from);
  const toDate = parseDate(req.body?.to);
  if (!fromDate || !toDate) {
    return res.status(400).json({ error: 'from and to must be dates in the form YYYY-MM-DD' });
  }
  if (fromDate > toDate) {
    return res.status(400).json({ error: 'from must not be after to' });
  }
  if ((toDate - fromDate) / DAY_MS >= MAX_RANGE_DAYS) {
    return res.status(400).json({ error: 'the date range must be at most one year' });
  }

  const { job, created } = await findOrCreateJob({ idempotencyKey, fromDate, toDate });
  if (!created) return res.status(202).json({ jobId: job.id });

  try {
    await sendExportMessage(job.id);
  } catch (err) {
    logger.error('could not queue export', { err, jobId: job.id });
    await prisma.exportJob.update({
      where: { id: job.id },
      data: { status: 'failed', error: 'The export could not be queued.' },
    });
    return res.status(503).json({ error: 'The export could not be started. Try again.' });
  }

  logger.info('export queued', { jobId: job.id });
  res.status(202).json({ jobId: job.id });
});

// GET /api/exports/:id - any api task can answer, because all state is in the database
exportsRouter.get('/:id', async (req, res) => {
  const job = await prisma.exportJob.findUnique({
    where: { id: req.params.id },
    select: { id: true, status: true, rowCount: true, error: true, createdAt: true, updatedAt: true },
  });
  if (!job) return res.status(404).json({ error: 'export not found' });
  res.json(job);
});

// GET /api/exports/:id/download - a short-lived link straight to S3
exportsRouter.get('/:id/download', async (req, res) => {
  const job = await prisma.exportJob.findUnique({ where: { id: req.params.id } });
  if (!job) return res.status(404).json({ error: 'export not found' });
  if (job.status !== 'done') return res.status(409).json({ error: 'export is not ready' });

  const fileName = `notes-${formatDate(job.fromDate)}-to-${formatDate(job.toDate)}.csv`;
  res.json({ url: await getDownloadUrl(job.s3Key, fileName) });
});

async function findOrCreateJob({ idempotencyKey, fromDate, toDate }) {
  const existing = await prisma.exportJob.findUnique({ where: { idempotencyKey } });
  if (existing) return { job: existing, created: false };
  try {
    const job = await prisma.exportJob.create({ data: { idempotencyKey, fromDate, toDate } });
    return { job, created: true };
  } catch (err) {
    // P2002 = unique constraint: a parallel request with the same key was faster.
    if (err.code !== 'P2002') throw err;
    const job = await prisma.exportJob.findUniqueOrThrow({ where: { idempotencyKey } });
    return { job, created: false };
  }
}

// "2026-12-20" -> midnight UTC. Returns null for anything else, including 2026-02-31.
function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && formatDate(date) === value ? date : null;
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}
