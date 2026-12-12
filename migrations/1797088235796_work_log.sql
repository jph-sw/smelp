-- Time tracking: a project admin turns it on per project, and members then log
-- time spent on work items. Off by default, so a project that doesn't track
-- time sees nothing new.
ALTER TABLE project ADD COLUMN timeTracking INTEGER NOT NULL DEFAULT 0
    CHECK (timeTracking IN (0, 1));

-- One entry of time spent on a work item: who, how many minutes, on which day
-- (a calendar day as YYYY-MM-DD, as the person logging it sees it) and an
-- optional note. A deleted account leaves its time behind, without a name.
-- Trashing an item keeps its logs; purging it removes them.
CREATE TABLE work_log (
    id        TEXT NOT NULL PRIMARY KEY,
    issueId   TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    userId    TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    minutes   INTEGER NOT NULL CHECK (minutes > 0),
    day       TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    note      TEXT,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
) STRICT;

CREATE INDEX work_log_issue ON work_log (issueId, day);
CREATE INDEX work_log_user ON work_log (userId, day);
