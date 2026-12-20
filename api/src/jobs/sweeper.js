// Finds export jobs that got stuck and queues them again (outbox pattern).
//
// Creating an export is two steps: insert the job, then send the SQS message.
// If the api dies in between, the job stays "pending" and no worker ever hears
// about it. The database row is the source of truth, so the sweeper can repair
// this by sending the message again. Extra messages are harmless: a worker must
// claim a job before it runs it.
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { sendExportMessage } from '../lib/sqs.js';

const INTERVAL_MS = 2 * 60_000;
const STUCK_AFTER_MS = 10 * 60_000;
const BATCH_SIZE = 100;
// Any number works, as long as every worker uses the same one.
const LOCK_ID = 727_001;

export function startSweeper(maxAttempts) {
  let running = null;

  const timer = setInterval(() => {
    if (running) return; // the previous sweep is still busy
    running = sweep(maxAttempts)
      .catch((err) => logger.error('sweep failed', { err }))
      .finally(() => {
        running = null;
      });
  }, INTERVAL_MS);

  return {
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}

export async function sweep(maxAttempts) {
  const jobIds = await markStuckJobs(maxAttempts);
  // Sent after the transaction. If sending fails, the job is simply found again
  // by a later sweep.
  for (const jobId of jobIds) {
    await sendExportMessage(jobId);
    logger.info('stuck job queued again', { jobId });
  }
}

function markStuckJobs(maxAttempts) {
  return prisma.$transaction(async (tx) => {
    // Only one worker sweeps at a time. The "xact" lock ends with the transaction.
    // A session lock could leak: Prisma has a connection pool, so the unlock
    // might run on a different connection than the lock.
    const [{ locked }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(${LOCK_ID}) AS locked`;
    if (!locked) return [];

    const before = new Date(Date.now() - STUCK_AFTER_MS);
    const stuck = {
      OR: [
        { status: 'pending', updatedAt: { lt: before } },
        { status: 'processing', heartbeatAt: { lt: before } },
      ],
    };

    // Give up on jobs that keep crashing their worker.
    const { count } = await tx.exportJob.updateMany({
      where: { ...stuck, attempts: { gte: maxAttempts } },
      data: { status: 'failed', error: `The export stopped unexpectedly ${maxAttempts} times.` },
    });
    if (count > 0) logger.error('stuck jobs failed, no attempts left', { count });

    const jobs = await tx.exportJob.findMany({
      where: stuck,
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: BATCH_SIZE,
    });
    // Repeating "stuck" skips jobs that a worker claimed a moment ago. The update
    // also refreshes updatedAt, so a job that is only waiting for a free worker
    // is sent again every 10 minutes, not on every sweep.
    const marked = await tx.exportJob.updateManyAndReturn({
      where: { id: { in: jobs.map((job) => job.id) }, ...stuck },
      data: { status: 'pending', heartbeatAt: null },
      select: { id: true },
    });
    return marked.map((job) => job.id);
  });
}
