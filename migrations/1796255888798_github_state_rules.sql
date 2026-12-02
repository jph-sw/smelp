-- The state a linked work item moves to when a pull request that mentions it
-- opens, and when one that closes it (Fixes GHB-1) merges. NULL leaves the item
-- where it is, which is the default. Deleting the state turns its rule off.
ALTER TABLE project_github_repo ADD COLUMN openedStateId TEXT REFERENCES state(id) ON DELETE SET NULL;
ALTER TABLE project_github_repo ADD COLUMN mergedStateId TEXT REFERENCES state(id) ON DELETE SET NULL;
