// Graceful shutdown, shared by the api and the worker (Phase 3).
// ECS sends SIGTERM, waits stopTimeout, then sends SIGKILL.
import { logger } from './logger.js';

// Runs cleanup() once on SIGTERM/SIGINT, then exits.
// timeoutMs must be shorter than the ECS stopTimeout of the service.
export function onShutdown(cleanup, timeoutMs) {
  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received, shutting down`);

    // Safety net in case cleanup never finishes.
    setTimeout(() => {
      logger.error('shutdown timed out, forcing exit');
      process.exit(1);
    }, timeoutMs).unref();

    try {
      await cleanup();
      logger.info('exiting');
      process.exit(0);
    } catch (err) {
      logger.error('error during shutdown', { err });
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Stops accepting connections and resolves when in-flight requests are finished.
export function closeHttpServer(server) {
  return new Promise((resolve, reject) => {
    // close() refuses new connections and drops the ones that are idle right now.
    // A busy connection becomes idle after its response, and keep-alive would then
    // hold it open for 65s, so keep sweeping until none are left.
    const sweep = setInterval(() => server.closeIdleConnections(), 250);
    server.close((err) => {
      clearInterval(sweep);
      if (err) reject(err);
      else resolve();
    });
  });
}
