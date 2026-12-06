-- A saved search is a named search query across a workspace's projects, opened
-- from the sidebar. A personal one shows only for the person who saved it; a
-- shared one shows for every workspace member. The query is stored as typed and
-- run through the work item search each time, so results only ever hold what
-- the viewer can read and follow the search language as it grows.
CREATE TABLE saved_search (
    id          TEXT NOT NULL PRIMARY KEY,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    userId      TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    query       TEXT NOT NULL,
    shared      INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
    createdAt   INTEGER NOT NULL,
    updatedAt   INTEGER NOT NULL
) STRICT;

CREATE INDEX saved_search_workspace ON saved_search (workspaceId);
CREATE INDEX saved_search_user ON saved_search (userId);
