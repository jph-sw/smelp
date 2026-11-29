-- Deleting a project used to leave its events behind. A project that later took
-- the same key, in any workspace, then showed them as its own. Every project
-- event belongs to a project with that key, in that workspace, created before
-- it. Events with no such project are left over from a deleted one, except the
-- record of the delete itself.
DELETE FROM activity_logs
WHERE rowid IN (
    SELECT rowid FROM (
        SELECT
            rowid,
            workspaceId,
            action,
            createdAt,
            CASE
                WHEN json_extract(metadata, '$.projectId') IS NOT NULL
                    THEN json_extract(metadata, '$.projectId')
                WHEN entityType = 'project' THEN entityId
                WHEN entityType = 'issue'
                    THEN substr(entityId, 1, length(rtrim(entityId, '0123456789')) - 1)
                WHEN entityType = 'comment' THEN substr(
                    json_extract(metadata, '$.issueId'),
                    1,
                    length(rtrim(json_extract(metadata, '$.issueId'), '0123456789')) - 1
                )
            END AS projectKey
        FROM activity_logs
    ) ev
    WHERE ev.projectKey IS NOT NULL
        AND ev.action <> 'project.deleted'
        AND NOT EXISTS (
            SELECT 1 FROM project p
            WHERE p.id = ev.projectKey
                AND p.workspaceId = ev.workspaceId
                AND p.createdAt <= ev.createdAt
        )
);
