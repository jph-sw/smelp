-- A report waiting in a project's triage queue has no work item yet, so a
-- notification about it has no issueId. Each person has one such row per
-- project: a newer report refreshes it rather than adding another, so a burst of
-- visitor reports is one line in the inbox. SQLite can't drop a column's NOT
-- NULL, so the table is rebuilt.
CREATE TABLE notification_new (
    id           TEXT NOT NULL PRIMARY KEY,
    userId       TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    workspaceId  TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    type         TEXT NOT NULL,
    actorId      TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    actorLogin   TEXT,
    issueId      TEXT REFERENCES issue(id) ON DELETE CASCADE,
    projectId    TEXT NOT NULL,
    commentId    TEXT REFERENCES comment(id) ON DELETE SET NULL,
    title        TEXT NOT NULL,
    createdAt    INTEGER NOT NULL,
    readAt       INTEGER
) STRICT;

INSERT INTO notification_new (
    id, userId, workspaceId, type, actorId, actorLogin, issueId, projectId,
    commentId, title, createdAt, readAt
)
SELECT
    id, userId, workspaceId, type, actorId, actorLogin, issueId, projectId,
    commentId, title, createdAt, readAt
FROM notification;

DROP TABLE notification;
ALTER TABLE notification_new RENAME TO notification;

CREATE UNIQUE INDEX notification_item ON notification (userId, issueId);
CREATE UNIQUE INDEX notification_triage ON notification (userId, projectId) WHERE issueId IS NULL;
CREATE INDEX notification_inbox ON notification (userId, workspaceId, createdAt DESC);
CREATE INDEX notification_unread ON notification (userId, workspaceId) WHERE readAt IS NULL;
CREATE INDEX notification_issueId ON notification (issueId);
CREATE INDEX notification_commentId ON notification (commentId);
