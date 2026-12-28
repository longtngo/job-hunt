-- Run BEFORE starting a release older than migration 0044. Back up the DB first, and stop the api first.
--   sqlite3 <db> < apps/api/scripts/b85-rollback.sql
-- An older release does not know the 'posts' run kind: a queued or running one stops its queue. Each is failed here; finished
-- ones are left alone. One transaction; a second run changes nothing.
-- .bail stops at the first error; .timeout waits for the write lock. Without them a failed BEGIN lets later statements autocommit alone.
.bail on
.timeout 10000
BEGIN IMMEDIATE;
UPDATE runs SET state = 'failed', error_kind = 'blocked', error = 'Rolled back: this release does not look for other posts.',
    finished_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE kind = 'posts' AND state IN ('queued', 'running');
COMMIT;
