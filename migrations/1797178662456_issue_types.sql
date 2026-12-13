-- Work item types move from a fixed list in code into each project's own
-- issue_type rows, so a later change can let admins edit them. Every project
-- gets Task, Bug, Story and Epic (DEFAULT_ISSUE_TYPES in @smelp/db).
--
-- Items and templates keep naming their type in `type`, now as the type's
-- display name ("Task", no longer "task"), behind a foreign key to the type's
-- (projectId, name). Renaming a type cascades to them; a type still in use
-- can't be deleted. Names compare without case, so the API accepts any case.
--
-- `kind` is what code relies on: an epic groups items, a bug names affected
-- releases. Code checks the kind, never the name.
--
-- SQLite can't add a constraint to a table, so issue and issue_template are
-- rebuilt. The migrator runs with foreign keys off, so dropping issue doesn't
-- cascade into comments and the rest. Rebuilding issue drops its triggers,
-- which are created again below as the issue_search and issue_resolution
-- migrations left them.

CREATE TABLE issue_type (
    id        TEXT NOT NULL PRIMARY KEY,
    projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name      TEXT NOT NULL COLLATE NOCASE,
    icon      TEXT NOT NULL,
    color     TEXT NOT NULL,
    kind      TEXT NOT NULL CHECK (kind IN ('standard', 'bug', 'epic')),
    position  INTEGER NOT NULL,
    UNIQUE (projectId, name)
) STRICT;

INSERT INTO issue_type (id, projectId, name, icon, color, kind, position)
SELECT lower(hex(randomblob(16))), project.id, d.name, d.icon, d.color, d.kind, d.position
FROM project
CROSS JOIN (
    SELECT 'Task' AS name, 'CheckmarkSquare02Icon' AS icon, 'sky' AS color, 'standard' AS kind, 0 AS position
    UNION ALL SELECT 'Bug', 'Bug02Icon', 'red', 'bug', 1
    UNION ALL SELECT 'Story', 'Bookmark02Icon', 'emerald', 'standard', 2
    UNION ALL SELECT 'Epic', 'FlashIcon', 'violet', 'epic', 3
) AS d;

-- So an item's history names its types the way the item now does.
UPDATE activity_logs SET
    oldValue = CASE lower(oldValue)
        WHEN 'task' THEN 'Task' WHEN 'bug' THEN 'Bug'
        WHEN 'story' THEN 'Story' WHEN 'epic' THEN 'Epic'
        ELSE oldValue
    END,
    newValue = CASE lower(newValue)
        WHEN 'task' THEN 'Task' WHEN 'bug' THEN 'Bug'
        WHEN 'story' THEN 'Story' WHEN 'epic' THEN 'Epic'
        ELSE newValue
    END
WHERE field = 'type';

CREATE TABLE issue_new (
    id TEXT NOT NULL PRIMARY KEY,
    assignee TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    state TEXT NOT NULL REFERENCES state(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    type TEXT NOT NULL,
    parentId TEXT REFERENCES issue(id) ON DELETE SET NULL,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    createdBy TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    updatedBy TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    cycleId TEXT REFERENCES cycle(id) ON DELETE SET NULL,
    moduleId TEXT REFERENCES module(id) ON DELETE SET NULL,
    dueDate TEXT,
    priority TEXT NOT NULL DEFAULT 'none',
    estimate REAL,
    rank TEXT NOT NULL DEFAULT '',
    deletedAt INTEGER,
    deletedBy TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    resolutionId TEXT REFERENCES resolution(id) ON DELETE SET NULL,
    FOREIGN KEY (projectId, type) REFERENCES issue_type (projectId, name) ON UPDATE CASCADE
);

INSERT INTO issue_new (
    id, assignee, state, title, description, type, parentId, workspaceId, projectId,
    createdAt, updatedAt, createdBy, updatedBy, cycleId, moduleId, dueDate, priority,
    estimate, rank, deletedAt, deletedBy, resolutionId
)
-- The old names were lowercase. Anything else was never valid, and becomes a task.
SELECT
    id, assignee, state, title, description,
    CASE lower(type)
        WHEN 'bug' THEN 'Bug'
        WHEN 'story' THEN 'Story'
        WHEN 'epic' THEN 'Epic'
        ELSE 'Task'
    END,
    parentId, workspaceId, projectId,
    createdAt, updatedAt, createdBy, updatedBy, cycleId, moduleId, dueDate, priority,
    estimate, rank, deletedAt, deletedBy, resolutionId
FROM issue;

DROP TABLE issue;
ALTER TABLE issue_new RENAME TO issue;

CREATE INDEX issue_assignee ON issue (assignee);
CREATE INDEX issue_cycleId ON issue (cycleId);
CREATE INDEX issue_moduleId ON issue (moduleId);
CREATE INDEX issue_project_rank ON issue (projectId, rank);
CREATE INDEX issue_parentId ON issue (parentId);
CREATE INDEX issue_workspace_assignee ON issue (workspaceId, assignee);
CREATE INDEX issue_project_state ON issue (projectId, state);
CREATE INDEX issue_dueDate ON issue (dueDate) WHERE dueDate IS NOT NULL AND assignee IS NOT NULL;
CREATE INDEX issue_trash ON issue (projectId, deletedAt) WHERE deletedAt IS NOT NULL;
CREATE INDEX issue_deletedAt ON issue (deletedAt) WHERE deletedAt IS NOT NULL;
CREATE INDEX issue_resolution ON issue (resolutionId);
CREATE INDEX issue_project_type ON issue (projectId, type);

CREATE TRIGGER issue_search_insert AFTER INSERT ON issue BEGIN
    INSERT OR IGNORE INTO issue_search_row (issueId) VALUES (new.id);
    DELETE FROM issue_search
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = new.id);
    INSERT INTO issue_search (rowid, title, description, comments)
    SELECT
        id,
        new.title,
        replace(replace(new.description, '](user:', ']('), '(/api/attachments/', '('),
        ''
    FROM issue_search_row
    WHERE issueId = new.id;
END;

CREATE TRIGGER issue_search_update AFTER UPDATE OF title, description ON issue BEGIN
    UPDATE issue_search SET
        title = new.title,
        description = replace(replace(new.description, '](user:', ']('), '(/api/attachments/', '(')
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = new.id);
END;

CREATE TRIGGER issue_search_delete AFTER DELETE ON issue BEGIN
    DELETE FROM issue_search
    WHERE rowid = (SELECT id FROM issue_search_row WHERE issueId = old.id);
    DELETE FROM issue_search_row WHERE issueId = old.id;
END;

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

CREATE TABLE issue_template_new (
    id          TEXT NOT NULL PRIMARY KEY,
    projectId   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    priority    TEXT NOT NULL DEFAULT 'none'
        CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
    createdAt   INTEGER NOT NULL,
    updatedAt   INTEGER NOT NULL,
    FOREIGN KEY (projectId, type) REFERENCES issue_type (projectId, name) ON UPDATE CASCADE
) STRICT;

INSERT INTO issue_template_new (id, projectId, name, type, description, priority, createdAt, updatedAt)
SELECT id, projectId, name,
    CASE lower(type)
        WHEN 'bug' THEN 'Bug'
        WHEN 'story' THEN 'Story'
        WHEN 'epic' THEN 'Epic'
        ELSE 'Task'
    END,
    description, priority, createdAt, updatedAt
FROM issue_template;

DROP TABLE issue_template;
ALTER TABLE issue_template_new RENAME TO issue_template;

CREATE UNIQUE INDEX issue_template_project_name
    ON issue_template (projectId, name COLLATE NOCASE);
CREATE INDEX issue_template_project_type ON issue_template (projectId, type);
