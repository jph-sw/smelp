-- What a workspace member's home page opens on. A row with a dashboardId opens
-- that dashboard; a row with NULL means the person chose the regular workspace
-- page over the workspace's default. No row follows the workspace default.
-- Deleting the dashboard drops the choice, so home falls back to the default.
CREATE TABLE dashboard_home (
    workspaceId TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    userId      TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    dashboardId TEXT REFERENCES dashboard(id) ON DELETE CASCADE,
    updatedAt   INTEGER NOT NULL,
    PRIMARY KEY (workspaceId, userId)
) STRICT;

CREATE INDEX dashboard_home_dashboard ON dashboard_home (dashboardId);

-- The home of members who haven't chosen one, set by a workspace admin. Only a
-- shared dashboard qualifies, and the API clears it when the dashboard stops
-- being shared.
ALTER TABLE workspace ADD COLUMN homeDashboardId TEXT REFERENCES dashboard(id) ON DELETE SET NULL;
