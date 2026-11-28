ALTER TABLE `rating_events` ADD `status_event_id` integer REFERENCES status_events(id);--> statement-breakpoint
ALTER TABLE `status_events` ADD `dismiss_score` real;--> statement-breakpoint
ALTER TABLE `status_events` ADD `dismiss_below` integer;--> statement-breakpoint
UPDATE `status_events` SET `dismiss_score` = `refresh_score`, `dismiss_below` = `refresh_below` WHERE `refresh_score` IS NOT NULL;--> statement-breakpoint
UPDATE `status_events` SET `dismiss_score` = s, `dismiss_below` = b FROM (
  SELECT id AS eid,
    CAST(substr(note, 27, instr(note, ' is below your line of ') - 27) AS REAL) AS s,
    CAST(substr(note, instr(note, ' is below your line of ') + 23, length(note) - instr(note, ' is below your line of ') - 23) AS INTEGER) AS b
  FROM `status_events` WHERE `to_status` = 'done' AND `outcome` = 'Abandoned' AND `from_status` IN ('initialized', 'ingested')
    AND `dismiss_score` IS NULL AND substr(note, 1, 26) = 'Auto-dismissed: fit score '
) WHERE id = eid AND b BETWEEN 1 AND 10
  AND note = 'Auto-dismissed: fit score ' || printf('%.1f', s) || ' is below your line of ' || b || '.';
