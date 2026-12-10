-- What a work item must have before it can enter the state, as a JSON array of
-- field names such as ["assignee","estimate"]. '[]' asks for nothing.
ALTER TABLE state ADD COLUMN requiredFields TEXT NOT NULL DEFAULT '[]';
