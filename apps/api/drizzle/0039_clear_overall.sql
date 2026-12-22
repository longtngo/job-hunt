-- The overall is always computed now: clear every job's standing user overall, as a history row (the old rows stay for learning).
INSERT INTO `rating_events` (`job_id`, `kind`, `by`, `criterion`, `value`, `source`, `at`)
SELECT r.`job_id`, 'score', 'user', 'overall', NULL, 'migration', CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM `rating_events` r
WHERE r.`value` IS NOT NULL
  AND r.`id` IN (SELECT MAX(`id`) FROM `rating_events` WHERE `kind` = 'score' AND `by` = 'user' AND `criterion` = 'overall' GROUP BY `job_id`);
