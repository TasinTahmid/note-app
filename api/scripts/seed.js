// Adds N test notes, spread evenly over the last 30 days.
// Usage: node scripts/seed.js [N]   (default 1200)
import { PrismaClient } from '@prisma/client';

const PERIOD_MS = 30 * 24 * 60 * 60 * 1000;
const BATCH_SIZE = 1000;

const total = Number(process.argv[2] ?? 1200);
if (!Number.isInteger(total) || total < 1) {
  console.error('Usage: node scripts/seed.js [number of notes]');
  process.exit(1);
}

const prisma = new PrismaClient();
const start = Date.now() - PERIOD_MS;

try {
  for (let from = 1; from <= total; from += BATCH_SIZE) {
    const size = Math.min(BATCH_SIZE, total - from + 1);
    await prisma.note.createMany({
      data: Array.from({ length: size }, (_, i) => {
        const number = from + i;
        return {
          title: `Seed note ${number}`,
          content: `Test note ${number} of ${total}`,
          createdAt: new Date(start + (number / total) * PERIOD_MS),
        };
      }),
    });
  }
  console.log(`Added ${total} notes`);
} finally {
  await prisma.$disconnect();
}
