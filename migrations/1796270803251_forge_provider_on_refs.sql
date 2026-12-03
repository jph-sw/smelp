-- A linked branch, commit or pull request names the forge it came from, so a
-- GitLab merge request reads as one even after its repository is disconnected.
-- Existing refs take the forge of the project's connection to their repository,
-- and are GitHub ones when that connection is gone.
ALTER TABLE issue_github_ref ADD COLUMN provider TEXT NOT NULL DEFAULT 'github';
UPDATE issue_github_ref SET provider = (
    SELECT c.provider FROM project_github_repo c JOIN issue i ON i.projectId = c.projectId
    WHERE i.id = issue_github_ref.issueId AND lower(c.repo) = lower(issue_github_ref.repo)
)
WHERE EXISTS (
    SELECT 1 FROM project_github_repo c JOIN issue i ON i.projectId = c.projectId
    WHERE i.id = issue_github_ref.issueId AND lower(c.repo) = lower(issue_github_ref.repo)
);

-- Logged pull request events get the same, from the project and repository
-- their payload names. Events left without one read as GitHub's.
UPDATE activity_logs SET metadata = json_set(metadata, '$.provider', (
    SELECT c.provider FROM project_github_repo c
    WHERE c.projectId = json_extract(activity_logs.metadata, '$.projectId')
        AND lower(c.repo) = lower(json_extract(activity_logs.metadata, '$.repo'))
))
WHERE action IN (
        'issue.pull_request_linked', 'issue.pull_request_merged',
        'issue.pull_request_unlinked'
    )
    AND json_valid(metadata)
    AND EXISTS (
        SELECT 1 FROM project_github_repo c
        WHERE c.projectId = json_extract(activity_logs.metadata, '$.projectId')
            AND lower(c.repo) = lower(json_extract(activity_logs.metadata, '$.repo'))
    );
