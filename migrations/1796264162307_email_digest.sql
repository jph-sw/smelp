-- How a person's notification emails arrive when they don't want one per event.
-- No row means immediately. hour is the local hour the digest goes out, in
-- timeZone (an IANA name). weekday (0 is Sunday) is only used by a weekly digest.
-- lastSentAt is when the last digest was claimed, so a restart never sends one
-- twice: a digest is due once the newest scheduled time is after it.
CREATE TABLE email_digest (
    userId            TEXT NOT NULL PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
    frequency         TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly')),
    hour              INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
    weekday           INTEGER NOT NULL DEFAULT 1 CHECK (weekday BETWEEN 0 AND 6),
    timeZone          TEXT NOT NULL,
    mentionsImmediate INTEGER NOT NULL DEFAULT 1 CHECK (mentionsImmediate IN (0, 1)),
    lastSentAt        INTEGER NOT NULL
) STRICT;

-- Notifications waiting for someone's next digest. Like the inbox, one row per
-- person per work item: a newer event updates it. A digest takes its rows away.
CREATE TABLE email_digest_entry (
    userId       TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    issueId      TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    workspaceId  TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    projectId    TEXT NOT NULL,
    type         TEXT NOT NULL,
    actorId      TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    createdAt    INTEGER NOT NULL,
    PRIMARY KEY (userId, issueId)
) STRICT, WITHOUT ROWID;

CREATE INDEX email_digest_entry_issueId ON email_digest_entry (issueId);
CREATE INDEX email_digest_entry_actorId ON email_digest_entry (actorId);
CREATE INDEX email_digest_entry_workspaceId ON email_digest_entry (workspaceId);
