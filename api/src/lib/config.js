// All configuration comes from environment variables and is validated once, at
// startup. A task with bad config exits immediately, so ECS never sends traffic
// to it and the deployment circuit breaker can roll back.

import path from 'node:path';

const errors = [];

// The api and the worker share this code, so the entrypoint tells them apart.
const serviceName = path.basename(process.argv[1] ?? '') === 'worker.js' ? 'worker' : 'api';

function required(name) {
  const value = process.env[name];
  if (!value) errors.push(`${name} is required`);
  return value;
}

function integer(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    errors.push(`${name} must be a non-negative integer (got "${raw}")`);
  }
  return value;
}

export const config = Object.freeze({
  serviceName,
  port: integer('PORT', 4000),
  databaseUrl: required('DATABASE_URL'),
  awsRegion: required('AWS_REGION'),
  sqsQueueUrl: required('SQS_QUEUE_URL'),
  s3Bucket: required('S3_BUCKET'),
  // Local only (LocalStack). Unset on AWS, where the SDK uses the real endpoints.
  awsEndpointUrl: process.env.AWS_ENDPOINT_URL || undefined,
  s3PublicEndpoint: process.env.S3_PUBLIC_ENDPOINT || undefined,
  // Simulation knob: sleep this long per exported row to make an export slow.
  exportRowDelayMs: integer('EXPORT_ROW_DELAY_MS', 0),
  // Baked into the image at build time (see Dockerfile).
  appVersion: process.env.APP_VERSION || 'dev',
});

if (errors.length > 0) {
  // logger.js imports this file, so write the JSON line by hand here.
  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      level: 'error',
      service: serviceName,
      version: process.env.APP_VERSION || 'dev',
      msg: 'invalid configuration',
      errors,
    }),
  );
  process.exit(1);
}
