-- The workspace activity feed breaks ties in createdAt by insertion order
-- (rowid), which every index already ends with, instead of the random id.
DROP INDEX activity_logs_feed;
CREATE INDEX activity_logs_feed ON activity_logs (workspaceId, createdAt);
