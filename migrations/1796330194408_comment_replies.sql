-- A comment can answer an earlier one on the same item. Deleting the earlier
-- comment leaves the reply as a plain comment.
ALTER TABLE comment ADD COLUMN replyToId TEXT REFERENCES comment(id) ON DELETE SET NULL;

CREATE INDEX comment_replyToId ON comment (replyToId);

-- A reply to your comment used to reach you as a comment on an item you watch,
-- so it starts out going wherever you chose for those.
INSERT INTO notification_preference (userId, type, channel, enabled)
SELECT userId, 'reply', channel, enabled
FROM notification_preference
WHERE type = 'comment';
