ALTER TABLE `status_events` ADD `refresh_score` real;--> statement-breakpoint
ALTER TABLE `status_events` ADD `refresh_below` integer;--> statement-breakpoint
UPDATE `status_events` SET `refresh_score` = s, `refresh_below` = b FROM (
  SELECT id AS eid,
    CAST(substr(note, 52, instr(note, ' is below your line of ') - 52) AS REAL) AS s,
    CAST(substr(note, instr(note, ' is below your line of ') + 23, length(note) - instr(note, ' is below your line of ') - 23) AS INTEGER) AS b
  FROM `status_events` WHERE `to_status` = 'done' AND substr(note, 1, 51) = 'Auto-dismissed after a research refresh: fit score '
) WHERE id = eid AND b BETWEEN 1 AND 10
  AND note = 'Auto-dismissed after a research refresh: fit score ' || printf('%.1f', s) || ' is below your line of ' || b || '.';
