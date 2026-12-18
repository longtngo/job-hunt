-- Run BEFORE rolling prod back past the confident-duplicates release. Back up the DB first, and stop the api first.
--   sqlite3 <db> < apps/api/scripts/b48-rollback.sql
-- The previous release has no way back from Done for a copy the AI moved there, so every job
-- whose newest status event is a move (has dup_run) with no duplicate_answers row for that
-- (job, run) goes back to initialized: one done->initialized event, outcome cleared.
-- Answered copies stay as they are, and so do archived ones and ones whose outcome the user changed since the move. One transaction; a second run changes nothing (the newest
-- event is then the initialized one, which has no dup_run).
-- .bail stops at the first error; .timeout waits for the write lock. Without them a failed BEGIN lets later statements autocommit alone.
.bail on
.timeout 10000
BEGIN IMMEDIATE;
CREATE TEMP TABLE b48_moved AS
  SELECT e.job_id AS job_id
  FROM jobs j
  JOIN status_events e ON e.job_id = j.id
   AND e.id = (SELECT max(id) FROM status_events WHERE job_id = j.id)
  WHERE j.status = 'done'
    AND e.to_status = 'done'
    AND e.dup_run IS NOT NULL
    AND j.archived_at IS NULL
    AND j.outcome IS e.outcome
    AND NOT EXISTS (SELECT 1 FROM duplicate_answers a WHERE a.job_id = j.id AND a.run_id = e.dup_run);
INSERT INTO status_events (job_id, from_status, to_status, outcome, note, at, follow_up_set)
  SELECT job_id, 'done', 'initialized', NULL, NULL, CAST(strftime('%s','now') AS INTEGER) * 1000, 0 FROM b48_moved;
UPDATE jobs SET status = 'initialized', outcome = NULL, status_changed_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE id IN (SELECT job_id FROM b48_moved);
DROP TABLE b48_moved;
COMMIT;
