-- Each person's secret calendar address (/ics/<token>.ics), which calendar apps
-- fetch without signing in. It's separate from sessions and API tokens, so it can
-- only read the feed. Only a hash is kept, and making a new one replaces the old.
CREATE TABLE calendar_feed (
    userId TEXT NOT NULL PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
    secretHash TEXT NOT NULL UNIQUE,
    createdAt INTEGER NOT NULL
) STRICT;
