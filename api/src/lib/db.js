// One PrismaClient per process: it owns the connection pool.
// During a rolling deploy old and new tasks run together, so the database
// briefly sees connections from both. Keep that in mind when sizing RDS.
import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();
