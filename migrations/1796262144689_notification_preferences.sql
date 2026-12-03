-- Which channels each kind of notification reaches, per person. Only choices that
-- differ from the default are stored: the inbox is on and email is off until the
-- person changes them. A new channel adds rows, not columns.
CREATE TABLE notification_preference (
    userId   TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    type     TEXT NOT NULL,
    channel  TEXT NOT NULL,
    enabled  INTEGER NOT NULL,
    PRIMARY KEY (userId, type, channel)
) STRICT, WITHOUT ROWID;

-- Whoever had email on keeps it on for every kind of notification there was.
INSERT INTO notification_preference (userId, type, channel, enabled)
SELECT u.id, t.type, 'email', 1
FROM auth_user u
CROSS JOIN (
    SELECT 'assigned' AS type UNION ALL
    SELECT 'comment' UNION ALL
    SELECT 'mention' UNION ALL
    SELECT 'status_changed'
) t
WHERE u.notifyByEmail = 1;

ALTER TABLE auth_user DROP COLUMN notifyByEmail;
