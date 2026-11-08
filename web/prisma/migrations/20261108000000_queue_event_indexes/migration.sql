-- CreateIndex
CREATE INDEX "job_queue_target_state_idx" ON "job_queue"("target", "state", "id");

-- CreateIndex
CREATE INDEX "system_events_ts_idx" ON "system_events"("ts" DESC);

