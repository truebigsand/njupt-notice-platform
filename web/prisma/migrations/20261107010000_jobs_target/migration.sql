-- AlterTable
ALTER TABLE "jobs" ADD COLUMN     "target" TEXT NOT NULL DEFAULT 'collector',
ALTER COLUMN "state" SET DEFAULT 'queued';

