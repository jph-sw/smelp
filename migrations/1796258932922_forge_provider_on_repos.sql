-- A connected repository can live on a forge other than GitHub. provider names
-- the forge, checked by the API rather than a CHECK so a new forge needs no
-- table rebuild. baseUrl is a self-hosted forge's address, like
-- https://git.example.com, and is null for GitHub. Every existing connection is
-- a GitHub one.
ALTER TABLE project_github_repo ADD COLUMN provider TEXT NOT NULL DEFAULT 'github';
ALTER TABLE project_github_repo ADD COLUMN baseUrl TEXT;
