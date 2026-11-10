-- AlterTable
ALTER TABLE "job_queue" ADD COLUMN     "started_at" TIMESTAMPTZ(6);

-- CreateIndex
CREATE INDEX "collector_gaps_detected_idx" ON "collector_gaps"("detected_at");

-- CreateIndex
CREATE INDEX "llm_usage_ts_idx" ON "llm_usage"("ts");

-- CreateIndex
CREATE INDEX "notice_item_sources_message_idx" ON "notice_item_sources"("message_id");

-- CreateIndex
CREATE INDEX "notice_items_status_created_idx" ON "notice_items"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notice_pushes_kind_sent_idx" ON "notice_pushes"("kind", "sent_at" DESC);

-- CreateIndex
CREATE INDEX "system_events_source_ts_idx" ON "system_events"("source", "ts" DESC);
