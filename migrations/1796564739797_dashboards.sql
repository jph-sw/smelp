-- A dashboard is a page of gadgets in a workspace that its owner arranges. A
-- shared one is readable by every workspace member, but only its owner edits it.
-- Gadgets run their queries as the person viewing, so a dashboard never shows
-- what the viewer can't read.
CREATE TABLE dashboard (
    id          TEXT NOT NULL PRIMARY KEY,
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    userId      TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    shared      INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
    createdAt   INTEGER NOT NULL,
    updatedAt   INTEGER NOT NULL
) STRICT;

CREATE INDEX dashboard_workspace ON dashboard (workspaceId);
CREATE INDEX dashboard_user ON dashboard (userId);

-- type names an entry in the API's gadget registry and config is that type's
-- settings as JSON. type has no CHECK so a new gadget type needs no migration.
-- Gadgets fill the grid in position order; width counts grid columns and height
-- grid rows.
CREATE TABLE dashboard_gadget (
    id          TEXT NOT NULL PRIMARY KEY,
    dashboardId TEXT NOT NULL REFERENCES dashboard(id) ON DELETE CASCADE,
    type        TEXT NOT NULL,
    title       TEXT NOT NULL,
    config      TEXT NOT NULL CHECK (json_valid(config)),
    position    INTEGER NOT NULL,
    width       INTEGER NOT NULL CHECK (width BETWEEN 1 AND 4),
    height      INTEGER NOT NULL CHECK (height BETWEEN 1 AND 4),
    createdAt   INTEGER NOT NULL,
    updatedAt   INTEGER NOT NULL
) STRICT;

CREATE INDEX dashboard_gadget_dashboard ON dashboard_gadget (dashboardId, position);
