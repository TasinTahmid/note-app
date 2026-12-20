// ALB health check for the web service. Not under /api, because the ALB sends
// /api/* to the api service. It does not call the api: if it did, an api outage
// would make ECS replace healthy web tasks too.
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ status: 'ok', version: process.env.APP_VERSION || 'dev' });
}
