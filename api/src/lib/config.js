// All configuration comes from environment variables and is validated once, at
// startup. A task with bad config exits immediately, so ECS never sends traffic
// to it and the deployment circuit breaker can roll back.

const errors = [];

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
  port: integer('PORT', 4000),
  databaseUrl: required('DATABASE_URL'),
  // Baked into the image at build time (see Dockerfile).
  appVersion: process.env.APP_VERSION || 'dev',
});

if (errors.length > 0) {
  // logger.js imports this file, so write the JSON line by hand here.
  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      level: 'error',
      version: process.env.APP_VERSION || 'dev',
      msg: 'invalid configuration',
      errors,
    }),
  );
  process.exit(1);
}
