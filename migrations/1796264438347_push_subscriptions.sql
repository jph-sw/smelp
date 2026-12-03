-- Browsers that agreed to show smelp's notifications, one row per browser
-- profile. The push service gives each one its own endpoint; smelp encrypts
-- every message to p256dh and auth, so only that browser can read it. A
-- subscription the push service has forgotten is deleted on the next send.
CREATE TABLE push_subscription (
    endpoint   TEXT NOT NULL PRIMARY KEY,
    userId     TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    createdAt  INTEGER NOT NULL
) STRICT;

CREATE INDEX push_subscription_user ON push_subscription (userId);
