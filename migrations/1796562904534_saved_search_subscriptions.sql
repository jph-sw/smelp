-- Someone who gets a saved search's results by email on a schedule, one row
-- per person per search. Like email_digest, hour is the local hour in timeZone
-- (an IANA name) and weekday (0 is Sunday) is only used weekly. lastSentAt is
-- when the last send was claimed, so a restart never sends one twice.
-- onlyWithResults skips a send whose search finds nothing. Deleting the search
-- or the person removes the row.
CREATE TABLE saved_search_subscription (
    savedSearchId   TEXT NOT NULL REFERENCES saved_search(id) ON DELETE CASCADE,
    userId          TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    frequency       TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly')),
    hour            INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
    weekday         INTEGER NOT NULL DEFAULT 1 CHECK (weekday BETWEEN 0 AND 6),
    timeZone        TEXT NOT NULL,
    onlyWithResults INTEGER NOT NULL DEFAULT 0 CHECK (onlyWithResults IN (0, 1)),
    lastSentAt      INTEGER NOT NULL,
    createdAt       INTEGER NOT NULL,
    PRIMARY KEY (savedSearchId, userId)
) STRICT, WITHOUT ROWID;

CREATE INDEX saved_search_subscription_user ON saved_search_subscription (userId);
