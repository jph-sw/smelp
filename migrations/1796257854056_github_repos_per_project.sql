-- A project can connect any number of GitHub repositories, each once. GitHub
-- names are case-insensitive, so octo/App and octo/app are the same repository.
-- SQLite can't drop a column's UNIQUE, so the table is rebuilt. Each connection
-- keeps its id, which is its webhook address, and its secret.
CREATE TABLE project_github_repo_new (
    id TEXT NOT NULL PRIMARY KEY,
    projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    repo TEXT NOT NULL COLLATE NOCASE,
    secret TEXT NOT NULL,
    createdBy TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    createdAt INTEGER NOT NULL,
    openedStateId TEXT REFERENCES state(id) ON DELETE SET NULL,
    mergedStateId TEXT REFERENCES state(id) ON DELETE SET NULL,
    UNIQUE (projectId, repo)
) STRICT;

INSERT INTO project_github_repo_new (
    id, projectId, repo, secret, createdBy, createdAt, openedStateId, mergedStateId
)
SELECT id, projectId, repo, secret, createdBy, createdAt, openedStateId, mergedStateId
FROM project_github_repo;

DROP TABLE project_github_repo;
ALTER TABLE project_github_repo_new RENAME TO project_github_repo;
