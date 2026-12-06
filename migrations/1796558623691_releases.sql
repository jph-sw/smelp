-- A release is a version a project ships, like "2.4". A project admin creates
-- them on the project's Releases tab, in the order `position` gives. A name is
-- used once per project, whatever its case.
--
-- `startDate` and `releaseDate` are days as YYYY-MM-DD, and either can be left
-- open. A release starts `unreleased`; marking it released fills an open
-- `releaseDate` with that day. `archived` hides an old release from pickers but
-- keeps it, and the work items that point at it.
CREATE TABLE release (
    id          TEXT NOT NULL PRIMARY KEY,
    projectId   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    startDate   TEXT,
    releaseDate TEXT,
    status      TEXT NOT NULL DEFAULT 'unreleased'
        CHECK (status IN ('unreleased', 'released', 'archived')),
    position    INTEGER NOT NULL,
    createdAt   INTEGER NOT NULL,
    createdBy   TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    updatedAt   INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX release_project_name
    ON release (projectId, name COLLATE NOCASE);
CREATE INDEX release_project_position ON release (projectId, position);
