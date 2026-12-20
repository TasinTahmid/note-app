// API entrypoint. The worker (Phase 3) will be a separate entrypoint in this codebase.
import express from 'express';
import { config } from './lib/config.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/db.js';
import { healthRouter } from './routes/health.js';
import { notesRouter } from './routes/notes.js';

// Must be shorter than the ECS stopTimeout (30s): after that ECS sends SIGKILL.
const SHUTDOWN_TIMEOUT_MS = 25_000;

const app = express();
app.disable('x-powered-by');

// Log every request when it finishes. Health checks are skipped because the ALB
// sends them constantly and they would drown out everything else.
app.use((req, res, next) => {
  if (req.path === '/api/health') return next();
  const start = Date.now();
  res.on('finish', () => {
    logger.info('request', {
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Date.now() - start,
    });
  });
  next();
});

app.use(express.json());

app.use('/api/health', healthRouter);
app.use('/api/notes', notesRouter);

app.use((req, res) => {
  res.status(404).json({ error: 'not found' });
});

// Express identifies error handlers by their 4 arguments, so keep "next".
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // body-parser sets a 4xx status on errors such as malformed JSON.
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: err.message });
  }
  logger.error('unhandled error', { err, method: req.method, path: req.originalUrl });
  res.status(500).json({ error: 'internal server error' });
});

// Connect before listening. With a wrong DATABASE_URL the task exits here and
// never becomes healthy, so the old version keeps serving.
try {
  await prisma.$connect();
} catch (err) {
  logger.error('could not connect to the database', { err });
  process.exit(1);
}

const server = app.listen(config.port, (err) => {
  if (err) {
    logger.error('could not start server', { err });
    process.exit(1);
  }
  logger.info('api listening', { port: config.port });
});

// The ALB reuses idle connections for up to 60s. If Node closed one first, the
// ALB could send a request into a closing socket and return a random 502.
// So Node must always keep idle connections open longer than the ALB does.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

// Graceful shutdown: ECS sends SIGTERM, waits stopTimeout, then sends SIGKILL.
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down`);

  // Safety net in case a request never finishes.
  setTimeout(() => {
    logger.error('shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  // close() refuses new connections and drops the ones that are idle right now.
  // A busy connection becomes idle after its response, and keep-alive would then
  // hold it open for 65s, so keep sweeping until none are left.
  const sweep = setInterval(() => server.closeIdleConnections(), 250);

  server.close(async () => {
    clearInterval(sweep);
    logger.info('all requests finished, http server closed');
    try {
      await prisma.$disconnect();
      logger.info('database disconnected, exiting');
      process.exit(0);
    } catch (err) {
      logger.error('error while disconnecting the database', { err });
      process.exit(1);
    }
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
