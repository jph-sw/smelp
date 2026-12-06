-- A project's automation rules: when something happens to a work item (the
-- trigger) and the item matches a search (the conditions), change it (the
-- actions). The trigger, conditions and actions are JSON objects with a "type"
-- (conditions: a search query), so new kinds of each need no new columns. The
-- conditions run with the rule creator's permissions.
CREATE TABLE automation_rule (
    id         TEXT NOT NULL PRIMARY KEY,
    projectId  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    "trigger"  TEXT NOT NULL,
    conditions TEXT NOT NULL DEFAULT '{}',
    actions    TEXT NOT NULL,
    createdBy  TEXT REFERENCES auth_user(id) ON DELETE SET NULL,
    createdAt  INTEGER NOT NULL,
    updatedAt  INTEGER NOT NULL
) STRICT;

CREATE INDEX automation_rule_project ON automation_rule (projectId);

-- One line of a rule's run log: the item it ran on and how it went. The item is
-- kept as its key at the time, with no foreign key, so the line outlives a move
-- or a delete. "skipped" is a run the chain limit stopped before it acted.
CREATE TABLE automation_run (
    id        TEXT NOT NULL PRIMARY KEY,
    ruleId    TEXT NOT NULL REFERENCES automation_rule(id) ON DELETE CASCADE,
    issueId   TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    outcome   TEXT NOT NULL CHECK (outcome IN ('success', 'error', 'skipped')),
    error     TEXT,
    depth     INTEGER NOT NULL
) STRICT;

CREATE INDEX automation_run_rule ON automation_run (ruleId, createdAt);

-- A comment a rule added has no author; this names the rule as it was called then.
ALTER TABLE comment ADD COLUMN automationRuleName TEXT;
