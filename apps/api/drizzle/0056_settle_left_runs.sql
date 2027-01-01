-- Apply for me is removed (backlog 292), and nothing else ends a run it left open. As its own start-up did: one that may have sent becomes
-- `confirm`, which counts as maybe applied; any other is closed, as sent nothing. The ones in the queue are closed too.
UPDATE `apply_runs` SET `state` = 'confirm', `reason` = NULL
WHERE `state` = 'submitting'
  OR (`state` IN ('starting', 'running', 'waiting', 'review', 'stopped') AND CASE WHEN json_valid(`fields_json`) THEN json_extract(`fields_json`, '$.maybeSent') END = 1);--> statement-breakpoint
UPDATE `apply_runs` SET `state` = 'closed', `reason` = 'restart', `ended_at` = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE `state` IN ('queued', 'starting', 'running', 'waiting', 'review', 'stopped');
