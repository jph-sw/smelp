-- A project that takes reports can also take them from visitors who aren't
-- signed in. Off unless a project admin turns it on, and it only counts while
-- intake itself is on. A visitor's report has no reporter, so reporterId becomes
-- nullable. SQLite can't drop NOT NULL from a column, so the table is rebuilt.
ALTER TABLE project ADD COLUMN anonymousIntake INTEGER NOT NULL DEFAULT 0
    CHECK (anonymousIntake IN (0, 1));

CREATE TABLE intake_report_new (
    id          TEXT NOT NULL PRIMARY KEY,
    projectId   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    reporterId  TEXT REFERENCES auth_user(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    description TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'accepted', 'declined')),
    issueId     TEXT REFERENCES issue(id) ON DELETE SET NULL,
    reviewedBy  TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    reviewedAt  INTEGER,
    createdAt   INTEGER NOT NULL
) STRICT;

INSERT INTO intake_report_new (
    id, projectId, reporterId, title, description, status, issueId, reviewedBy,
    reviewedAt, createdAt
)
SELECT id, projectId, reporterId, title, description, status, issueId, reviewedBy,
    reviewedAt, createdAt
FROM intake_report;

DROP TABLE intake_report;
ALTER TABLE intake_report_new RENAME TO intake_report;

CREATE INDEX intake_report_project_status ON intake_report (projectId, status, createdAt);
CREATE INDEX intake_report_reporter ON intake_report (reporterId);
CREATE INDEX intake_report_issue ON intake_report (issueId);
CREATE INDEX intake_report_reviewer ON intake_report (reviewedBy);
