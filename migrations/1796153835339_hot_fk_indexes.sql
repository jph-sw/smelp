-- Foreign keys and hot lookups that had no index, so reads like the board's
-- states and My work, and every ON DELETE CASCADE from a parent row, scanned the
-- whole child table.
CREATE INDEX state_project_position ON state (projectId, position);
CREATE INDEX project_workspaceId ON project (workspaceId);
CREATE INDEX project_spaceId ON project (spaceId);
CREATE INDEX workspace_spaceId ON workspace (spaceId);
-- auth_space_member_space_user leads with spaceId, so it can't find a user's spaces.
CREATE INDEX auth_space_member_userId ON auth_space_member (userId);
CREATE INDEX issue_parentId ON issue (parentId);
CREATE INDEX issue_workspace_assignee ON issue (workspaceId, assignee);
CREATE INDEX issue_project_state ON issue (projectId, state);
-- notification_item leads with userId, so it can't serve a cascade from an issue.
CREATE INDEX notification_issueId ON notification (issueId);
CREATE INDEX notification_commentId ON notification (commentId);
-- auth_account_oidc_user covers only oidc rows, so password accounts went unindexed.
CREATE INDEX auth_account_user_provider ON auth_account (userId, providerId);
CREATE INDEX auth_session_userId ON auth_session (userId);
