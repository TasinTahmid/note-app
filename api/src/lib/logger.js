// Minimal structured logger: one JSON object per line on stdout.
// On ECS the awslogs driver ships stdout to CloudWatch, where the JSON fields
// are searchable (e.g. filter by version during a deployment).
import { config } from './config.js';

function write(level, msg, fields = {}) {
  const line = {
    time: new Date().toISOString(),
    level,
    service: config.serviceName,
    version: config.appVersion,
    msg,
    ...fields,
  };
  // Error objects serialize to "{}" by default, so unpack them.
  if (line.err instanceof Error) {
    line.err = { message: line.err.message, stack: line.err.stack };
  }
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

export const logger = {
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
};
