-- A saved view is a named set of board search params (filters, Board or List,
-- sort) that opens a project the same way each time. A personal view shows only
-- for the person who saved it; a shared one shows for every project member.
-- The params are the board's URL search, stored as a JSON object.
CREATE TABLE saved_view (
    id        TEXT NOT NULL PRIMARY KEY,
    projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    userId    TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    shared    INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
    search    TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
) STRICT;

CREATE INDEX saved_view_project ON saved_view (projectId);
CREATE INDEX saved_view_user ON saved_view (userId);
