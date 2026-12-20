import { Router } from 'express';
import { config } from '../lib/config.js';

export const healthRouter = Router();

// ALB health check: "is this process able to answer HTTP?"
// It deliberately does not check the database, SQS or S3. If it did, one short
// outage of a shared dependency would mark every task unhealthy at once, and
// ECS would replace them all, which makes the outage worse.
healthRouter.get('/', (req, res) => {
  res.json({ status: 'ok', version: config.appVersion });
});
