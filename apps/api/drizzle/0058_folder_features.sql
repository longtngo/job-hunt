-- The context folders are used by essay drafts and the resume maker too (backlog 300): on for folders that are there already, as for new ones.
UPDATE `mcp_servers` SET `features_json` = (
  SELECT json_group_array(`value`) FROM (SELECT `value` FROM json_each(`mcp_servers`.`features_json`) UNION SELECT 'essay' UNION SELECT 'resume')
) WHERE `kind` = 'reports' AND json_valid(`features_json`);
