-- Run BEFORE rolling prod back past the still-open check release. Back up the DB first, and stop the api first.
--   sqlite3 <db> < apps/api/scripts/b73-rollback.sql
-- The previous release shows a job the check closed as "Passed". So every job whose newest status event is a closing (has
-- closed_json) goes back to To decide: the closing event is deleted, with every rating row on it (the user's note edits, kind
-- comment, among them), and the job is ingested again with no outcome and no stored check (check_at, check_json), with
-- status_changed_at that of the event before. Left alone: jobs the user answered (kept out, another outcome,
-- an ending) and archived ones. One transaction; a second run changes nothing (the newest event is then no closing).
-- .bail stops at the first error; .timeout waits for the write lock. Without them a failed BEGIN lets later statements autocommit alone.
.bail on
.timeout 10000
BEGIN IMMEDIATE;
CREATE TEMP TABLE b73_closed AS
  SELECT e.job_id AS job_id, e.id AS event_id
  FROM jobs j
  JOIN status_events e ON e.job_id = j.id
   AND e.id = (SELECT max(id) FROM status_events WHERE job_id = j.id)
  WHERE j.status = 'done'
    AND e.closed_json IS NOT NULL
    AND e.ending IS NULL
    AND j.archived_at IS NULL
    AND j.outcome IS e.outcome
    AND NOT EXISTS (SELECT 1 FROM rating_events r WHERE r.status_event_id = e.id AND r.kind = 'closed_ok');
DELETE FROM rating_events WHERE status_event_id IN (SELECT event_id FROM b73_closed); -- foreign keys need it gone first
DELETE FROM status_events WHERE id IN (SELECT event_id FROM b73_closed);
UPDATE jobs SET status = 'ingested', outcome = NULL, check_at = NULL, check_json = NULL,
    status_changed_at = coalesce((SELECT at FROM status_events WHERE job_id = jobs.id ORDER BY id DESC LIMIT 1), created_at)
  WHERE id IN (SELECT job_id FROM b73_closed);
DROP TABLE b73_closed;
COMMIT;
