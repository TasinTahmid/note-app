// Worker entrypoint: takes export jobs from SQS, one at a time.
//
// SQS can deliver a message twice, and a worker can die at any moment. So the
// database decides who runs a job: a worker must claim it first, and it only
// writes to a job while it still owns that claim.
import { setTimeout as sleep } from 'node:timers/promises';
import { exportCsv } from './jobs/exportCsv.js';
import { startSweeper } from './jobs/sweeper.js';
import { config } from './lib/config.js';
import { prisma } from './lib/db.js';
import { logger } from './lib/logger.js';
import { onShutdown } from './lib/shutdown.js';
import { changeVisibility, deleteMessage, receiveMessage, VISIBILITY_TIMEOUT_S } from './lib/sqs.js';

const MAX_ATTEMPTS = 3;
const HEARTBEAT_MS = 60_000;
// Three missed heartbeats mean the worker is dead. Must be shorter than the
// visibility timeout: when SQS redelivers the message, the job must be claimable.
const STALE_AFTER_MS = 3 * HEARTBEAT_MS;
// Must be shorter than the ECS stopTimeout (120s).
const SHUTDOWN_TIMEOUT_MS = 60_000;

const stopping = new AbortController();

async function run() {
  while (!stopping.signal.aborted) {
    try {
      const message = await receiveMessage();
      if (!message) continue;
      if (stopping.signal.aborted) {
        // Arrived in the last poll, after SIGTERM: leave it to another worker.
        await changeVisibility(message, 0);
        logger.info('message returned to the queue');
        return;
      }
      await handleMessage(message);
    } catch (err) {
      // The message was not deleted, so SQS delivers it again later.
      logger.error('worker loop error', { err });
      await sleep(5000, undefined, { signal: stopping.signal }).catch(() => {});
    }
  }
}

async function handleMessage(message) {
  const jobId = parseJobId(message.Body);
  const job = jobId && (await prisma.exportJob.findUnique({ where: { id: jobId } }));
  if (!job) {
    logger.warn('message without a matching job, deleting it', { body: message.Body });
    return deleteMessage(message);
  }
  if (job.status === 'done' || job.status === 'failed') {
    logger.info('job is already finished, deleting duplicate message', { jobId, status: job.status });
    return deleteMessage(message);
  }

  const claimed = await claimJob(jobId);
  // Someone else is running this job, or it has used up its attempts.
  if (!claimed) return deleteMessage(message);

  logger.info('job started', { jobId, attempt: claimed.attempts });
  await runJob(claimed, message);
}

// Takes the job if it is waiting, or if its previous worker died. The check and
// the change are one UPDATE statement, so only one worker can win.
async function claimJob(jobId) {
  const claimable = {
    id: jobId,
    OR: [
      { status: 'pending' },
      { status: 'processing', heartbeatAt: { lt: new Date(Date.now() - STALE_AFTER_MS) } },
    ],
  };

  // A worker that crashes (for example out of memory) never reaches the error
  // handling in runJob, so give up here. Otherwise it would crash forever.
  const exhausted = await prisma.exportJob.updateMany({
    where: { ...claimable, attempts: { gte: MAX_ATTEMPTS } },
    data: { status: 'failed', error: `The export stopped unexpectedly ${MAX_ATTEMPTS} times.` },
  });
  if (exhausted.count > 0) {
    logger.error('job failed, no attempts left', { jobId });
    return null;
  }

  const { count } = await prisma.exportJob.updateMany({
    where: claimable,
    data: { status: 'processing', attempts: { increment: 1 }, heartbeatAt: new Date(), error: null },
  });
  if (count === 0) {
    logger.info('job is running on another worker, deleting duplicate message', { jobId });
    return null;
  }
  return prisma.exportJob.findUniqueOrThrow({ where: { id: jobId } });
}

// Updates the job only while this worker owns it. Every new claim raises
// "attempts", so a worker that lost the job no longer matches.
async function updateOwnedJob(job, data) {
  const { count } = await prisma.exportJob.updateMany({
    where: { id: job.id, status: 'processing', attempts: job.attempts },
    data,
  });
  return count === 1;
}

async function runJob(job, message) {
  const jobId = job.id;
  const lost = new AbortController();
  const heartbeat = startHeartbeat(job, message, () => lost.abort());

  try {
    const { s3Key, rowCount } = await exportCsv(job, AbortSignal.any([stopping.signal, lost.signal]));
    // Order matters: file in S3, then "done", then delete the message. If the
    // worker dies in between, the redelivered message finds "done" and is deleted.
    if (!(await updateOwnedJob(job, { status: 'done', s3Key, rowCount }))) {
      throw new Error('job was taken over by another worker');
    }
    logger.info('job done', { jobId, rowCount, s3Key });
  } catch (err) {
    // Wait for a running heartbeat first: it could hide the message again after
    // we make it visible below.
    await heartbeat.stop();
    if (stopping.signal.aborted) return releaseJob(job, message);
    return handleFailure(job, message, err);
  }

  await heartbeat.stop();
  await deleteMessage(message);
}

// Shutdown during an export: hand the job to the next worker right away.
async function releaseJob(job, message) {
  logger.info('upload aborted', { jobId: job.id });
  // Database first. If the message became visible first, a new worker could
  // claim the job and we would then overwrite its status.
  const released = await updateOwnedJob(job, {
    status: 'pending',
    attempts: { decrement: 1 }, // a deploy is not a failure
    heartbeatAt: null,
  });
  if (!released) return;
  await changeVisibility(message, 0);
  logger.info('job released', { jobId: job.id });
}

async function handleFailure(job, message, err) {
  const jobId = job.id;
  const isLastAttempt = job.attempts >= MAX_ATTEMPTS;
  logger.error('job attempt failed', { jobId, attempt: job.attempts, err });

  const updated = await updateOwnedJob(
    job,
    isLastAttempt
      ? { status: 'failed', error: `The export failed ${job.attempts} times: ${err.message}` }
      : { status: 'pending', heartbeatAt: null },
  );
  if (!updated) {
    logger.warn('job belongs to another worker now, leaving it alone', { jobId });
    return;
  }
  if (isLastAttempt) await deleteMessage(message);
  else await changeVisibility(message, 0); // retry now
}

// Tells SQS ("keep the message hidden") and the database ("still alive") that
// the job is running. This is what allows a 30 minute job with a 5 minute timeout.
function startHeartbeat(job, message, onLost) {
  let running = Promise.resolve();

  async function beat() {
    try {
      await changeVisibility(message, VISIBILITY_TIMEOUT_S);
      const owned = await updateOwnedJob(job, { heartbeatAt: new Date() });
      if (owned) logger.info('heartbeat', { jobId: job.id });
      else onLost();
    } catch (err) {
      // One missed heartbeat is harmless, the next one can still succeed.
      logger.warn('heartbeat failed', { jobId: job.id, err });
    }
  }

  const timer = setInterval(() => {
    running = beat();
  }, HEARTBEAT_MS);

  return {
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}

function parseJobId(body) {
  try {
    const { jobId } = JSON.parse(body);
    return typeof jobId === 'string' ? jobId : null;
  } catch {
    return null;
  }
}

try {
  await prisma.$connect();
} catch (err) {
  logger.error('could not connect to the database', { err });
  process.exit(1);
}
logger.info('worker started', { exportRowDelayMs: config.exportRowDelayMs });

const loop = run();
const sweeper = startSweeper(MAX_ATTEMPTS);

// Graceful shutdown: release the current job, start no new poll, then exit.
// An idle worker first lets its running poll end (up to 20s). Cutting it off is
// risky: SQS may hand a message to the closed connection, and then that message
// stays hidden until the visibility timeout ends.
onShutdown(async () => {
  stopping.abort();
  await Promise.all([loop, sweeper.stop()]);
  await prisma.$disconnect();
}, SHUTDOWN_TIMEOUT_MS);
