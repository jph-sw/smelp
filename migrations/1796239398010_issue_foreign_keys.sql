-- issue.state, issue.parentId and issue.assignee get foreign keys, so a write that
-- points a work item at something that doesn't exist fails instead of hiding the
-- item from every query that joins it. SQLite can't add a constraint to a column,
-- so the table is rebuilt. The migrator runs with foreign keys off, which keeps
-- the DROP from cascading into comments, attachments and the rest.

-- First repair rows the new constraints would reject.

-- A project whose items have nowhere to go gets the Backlog a new project starts with.
INSERT INTO state (id, value, name, color, "group", projectId, isDefault, position)
SELECT lower(hex(randomblob(16))), 'backlog', 'Backlog', '#94a3b8', 'backlog', p.id, TRUE, 0
FROM project p
WHERE NOT EXISTS (SELECT 1 FROM state s WHERE s.projectId = p.id)
    AND EXISTS (SELECT 1 FROM issue i WHERE i.projectId = p.id);

-- An item whose state is gone, or belongs to another project, moves to its
-- project's default state, or its first state when none is marked default.
UPDATE issue SET state = (
    SELECT s.id FROM state s
    WHERE s.projectId = issue.projectId
    ORDER BY s.isDefault DESC, s.position, s.id
    LIMIT 1
)
WHERE NOT EXISTS (
    SELECT 1 FROM state s WHERE s.id = issue.state AND s.projectId = issue.projectId
);

-- A sub-item of a deleted item becomes a top-level item, as deleting one does today.
UPDATE issue SET parentId = NULL
WHERE parentId IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM issue p WHERE p.id = issue.parentId);

UPDATE issue SET assignee = NULL
WHERE assignee IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM auth_user u WHERE u.id = issue.assignee);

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
    rank TEXT NOT NULL DEFAULT ''
);

INSERT INTO issue_new (
    id, assignee, state, title, description, type, parentId, workspaceId, projectId,
    createdAt, updatedAt, createdBy, updatedBy, cycleId, moduleId, dueDate, priority,
    estimate, rank
)
SELECT
    id, assignee, state, title, description, type, parentId, workspaceId, projectId,
    createdAt, updatedAt, createdBy, updatedBy, cycleId, moduleId, dueDate, priority,
    estimate, rank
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
