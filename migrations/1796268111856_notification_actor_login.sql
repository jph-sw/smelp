-- Who caused a notification when nobody in smelp did: the forge login (GitHub,
-- Gitea, Forgejo or GitLab) of the person whose pull request moved the item.
-- Read only when actorId is null.
ALTER TABLE notification ADD COLUMN actorLogin TEXT;
ALTER TABLE email_digest_entry ADD COLUMN actorLogin TEXT;
