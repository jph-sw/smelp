-- States still on the old all-white default get their group's color. A color someone picked stays.
UPDATE state SET color = CASE "group"
	WHEN 'backlog' THEN '#94a3b8'
	WHEN 'unstarted' THEN '#3b82f6'
	WHEN 'started' THEN '#f59e0b'
	WHEN 'completed' THEN '#22c55e'
	WHEN 'cancelled' THEN '#ef4444'
END
WHERE lower(color) = '#ffffff'
	AND "group" IN ('backlog', 'unstarted', 'started', 'completed', 'cancelled');
