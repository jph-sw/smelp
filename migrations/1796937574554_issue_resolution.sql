-- Each work item's resolution (see the item_resolutions migration): set while
-- it's in a completed or cancelled state, else null.
ALTER TABLE issue ADD COLUMN resolutionId TEXT REFERENCES resolution(id) ON DELETE SET NULL;

CREATE INDEX issue_resolution ON issue (resolutionId);

-- Items closed before resolutions existed: completed ones were done, cancelled
-- ones weren't going to be, unless they duplicate another item.
UPDATE issue SET resolutionId = (
    SELECT resolution.id FROM resolution
    WHERE resolution.projectId = issue.projectId
        AND resolution.name = CASE
            WHEN (SELECT "group" FROM state WHERE state.id = issue.state) = 'completed' THEN 'Done'
            WHEN EXISTS (
                SELECT 1 FROM issue_relation
                WHERE issue_relation.sourceId = issue.id AND issue_relation.type = 'duplicates'
            ) THEN 'Duplicate'
            ELSE 'Won''t do'
        END
)
WHERE issue.state IN (SELECT id FROM state WHERE "group" IN ('completed', 'cancelled'));

-- Triggers keep the rule on every write path (the API, bulk edits, automation,
-- the forge webhooks, imports, deleting a state): an item entering a closed
-- state without a resolution gets the project's default, and an item leaving
-- one loses it. The default is Duplicate for an item marked as a duplicate of
-- another, else the project's first resolution. A write that names a
-- resolution sets it before the state, so these leave it be.
--
-- A state that changes group has its items' state written again in the same
-- transaction (UPDATE issue SET state = state), which runs these triggers.
-- No trigger on another table reads issue, so rebuilding issue works as
-- before; it drops these, so such a migration must create them again, as by
-- running this file. They read state, resolution and issue_relation, so a
-- migration that rebuilds one of those must drop these triggers first and
-- create them again, or renaming the new table into place fails.

CREATE TRIGGER issue_resolution_insert AFTER INSERT ON issue
WHEN new.resolutionId IS NULL
    AND (SELECT "group" FROM state WHERE id = new.state) IN ('completed', 'cancelled')
BEGIN
    UPDATE issue SET resolutionId = COALESCE(
        (
            SELECT id FROM resolution
            WHERE projectId = new.projectId AND lower(name) = 'duplicate'
                AND EXISTS (
                    SELECT 1 FROM issue_relation
                    WHERE sourceId = new.id AND type = 'duplicates'
                )
        ),
        (SELECT id FROM resolution WHERE projectId = new.projectId ORDER BY position, rowid LIMIT 1)
    )
    WHERE id = new.id;
END;

CREATE TRIGGER issue_resolution_insert_open AFTER INSERT ON issue
WHEN new.resolutionId IS NOT NULL
    AND (SELECT "group" FROM state WHERE id = new.state) NOT IN ('completed', 'cancelled')
BEGIN
    UPDATE issue SET resolutionId = NULL WHERE id = new.id;
END;

CREATE TRIGGER issue_resolution_close AFTER UPDATE OF state ON issue
WHEN new.resolutionId IS NULL
    AND (SELECT "group" FROM state WHERE id = new.state) IN ('completed', 'cancelled')
BEGIN
    UPDATE issue SET resolutionId = COALESCE(
        (
            SELECT id FROM resolution
            WHERE projectId = new.projectId AND lower(name) = 'duplicate'
                AND EXISTS (
                    SELECT 1 FROM issue_relation
                    WHERE sourceId = new.id AND type = 'duplicates'
                )
        ),
        (SELECT id FROM resolution WHERE projectId = new.projectId ORDER BY position, rowid LIMIT 1)
    )
    WHERE id = new.id;
END;

CREATE TRIGGER issue_resolution_reopen AFTER UPDATE OF state ON issue
WHEN new.resolutionId IS NOT NULL
    AND (SELECT "group" FROM state WHERE id = new.state) NOT IN ('completed', 'cancelled')
BEGIN
    UPDATE issue SET resolutionId = NULL WHERE id = new.id;
END;
