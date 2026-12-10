-- Why a closed work item was closed: Done, Won't do, Duplicate, Cannot
-- reproduce. Each project keeps its own list in its own order. An item in a
-- completed or cancelled state has one, and an item in any other state has none.
CREATE TABLE resolution (
    id        TEXT NOT NULL PRIMARY KEY,
    projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    position  INTEGER NOT NULL
) STRICT;

CREATE INDEX resolution_project ON resolution (projectId, position);
CREATE UNIQUE INDEX resolution_project_name ON resolution (projectId, lower(name));

-- Every project starts with the same four, as a new project does.
INSERT INTO resolution (id, projectId, name, position)
SELECT lower(hex(randomblob(16))), project.id, defaults.name, defaults.position
FROM project, (
    SELECT 'Done' AS name, 0 AS position
    UNION ALL SELECT 'Won''t do', 1
    UNION ALL SELECT 'Duplicate', 2
    UNION ALL SELECT 'Cannot reproduce', 3
) AS defaults;
