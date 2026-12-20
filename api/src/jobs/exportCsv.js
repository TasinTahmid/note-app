// Streams notes from the database through a CSV formatter into S3.
// The whole file is never in memory, only a batch of rows and a few upload parts.
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { AbortMultipartUploadCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { stringify } from 'csv-stringify';
import { config } from '../lib/config.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { s3 } from '../lib/s3.js';

const BATCH_SIZE = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

// Returns { s3Key, rowCount }. Rejects when the signal is aborted.
export async function exportCsv(job, signal) {
  // Same job, same key: a re-run overwrites the file instead of adding a second one.
  const s3Key = `exports/${job.id}.csv`;
  let rowCount = 0;

  async function* rows() {
    for await (const note of readNotes(job)) {
      signal.throwIfAborted();
      if (config.exportRowDelayMs > 0) await sleep(config.exportRowDelayMs, undefined, { signal });
      rowCount += 1;
      yield note;
    }
  }

  const csv = stringify({
    header: true,
    columns: ['id', 'title', 'content', 'createdAt'],
    cast: { date: (value) => value.toISOString() },
    bom: true, // without it Excel shows Bangla text as garbage
  });

  // Multipart upload: S3 only shows the file once every part has arrived, so a
  // half-finished export is never visible.
  const upload = new Upload({
    client: s3,
    params: { Bucket: config.s3Bucket, Key: s3Key, Body: csv, ContentType: 'text/csv; charset=utf-8' },
  });
  const abortUpload = () => upload.abort();
  signal.addEventListener('abort', abortUpload, { once: true });

  try {
    // Wait for both, also on failure, so nothing keeps running in the background.
    const results = await Promise.allSettled([pipeline(rows, csv, { signal }), upload.done()]);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      await discardParts(upload.uploadId, s3Key);
      throw failed.reason;
    }
  } finally {
    signal.removeEventListener('abort', abortUpload);
  }
  return { s3Key, rowCount };
}

// Deletes the parts that were already uploaded. The Upload class also does this,
// but in the background: during a shutdown the process could exit before that.
async function discardParts(uploadId, s3Key) {
  if (!uploadId) return; // small file, or nothing uploaded yet
  try {
    await s3.send(
      new AbortMultipartUploadCommand({ Bucket: config.s3Bucket, Key: s3Key, UploadId: uploadId }),
    );
  } catch (err) {
    if (err.name === 'NoSuchUpload') return; // already cleaned up
    // Not critical: the S3 lifecycle rule removes leftover parts after a day.
    logger.warn('could not discard uploaded parts', { s3Key, err });
  }
}

// Yields the notes of the date range in batches, oldest first.
async function* readNotes({ fromDate, toDate }) {
  const end = new Date(toDate.getTime() + DAY_MS); // include the whole toDate day
  let last = null;

  while (true) {
    const batch = await prisma.note.findMany({
      where: {
        createdAt: { gte: fromDate, lt: end },
        // Continue after the last row. Comparing values keeps working even if
        // that row was deleted in the meantime.
        ...(last && {
          OR: [
            { createdAt: { gt: last.createdAt } },
            { createdAt: last.createdAt, id: { gt: last.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
    });
    yield* batch;
    if (batch.length < BATCH_SIZE) return;
    last = batch.at(-1);
  }
}
