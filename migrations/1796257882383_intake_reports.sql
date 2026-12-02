-- Intake lets people outside a public project report work into it. Off unless a
-- project admin turns it on. A report waits in the project's triage queue, apart
-- from its work items, until a member accepts it (it becomes a work item in the
-- backlog) or declines it.
ALTER TABLE project ADD COLUMN intake INTEGER NOT NULL DEFAULT 0 CHECK (intake IN (0, 1));

CREATE TABLE intake_report (
    id          TEXT NOT NULL PRIMARY KEY,
    projectId   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    reporterId  TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    description TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'accepted', 'declined')),
    issueId     TEXT REFERENCES issue(id) ON DELETE SET NULL,
    reviewedBy  TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    reviewedAt  INTEGER,
    createdAt   INTEGER NOT NULL
) STRICT;

CREATE INDEX intake_report_project_status ON intake_report (projectId, status, createdAt);
CREATE INDEX intake_report_reporter ON intake_report (reporterId);
CREATE INDEX intake_report_issue ON intake_report (issueId);
CREATE INDEX intake_report_reviewer ON intake_report (reviewedBy);
