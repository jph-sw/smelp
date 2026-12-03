-- A work item template is how a new item of a project starts: its type, a
-- Markdown description like "Steps / Expected / Actual", a priority and labels.
-- The create dialog fills them in when someone picks the template, and picks the
-- first template of a type (by name) when someone picks that type. A name is
-- used once per project, whatever its case. Deleting a label takes it off every
-- template that had it.
CREATE TABLE issue_template (
    id          TEXT NOT NULL PRIMARY KEY,
    projectId   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('task', 'bug', 'story', 'epic')),
    description TEXT NOT NULL DEFAULT '',
    priority    TEXT NOT NULL DEFAULT 'none'
        CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
    createdAt   INTEGER NOT NULL,
    updatedAt   INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX issue_template_project_name
    ON issue_template (projectId, name COLLATE NOCASE);

CREATE TABLE issue_template_label (
    templateId TEXT NOT NULL REFERENCES issue_template(id) ON DELETE CASCADE,
    labelId    TEXT NOT NULL REFERENCES label(id) ON DELETE CASCADE,
    PRIMARY KEY (templateId, labelId)
) STRICT;

CREATE INDEX issue_template_label_label ON issue_template_label (labelId);
