-- The newest slot a scheduled rule ran for (a daily or weekly hour, as epoch
-- milliseconds). A slot missed while the server was down runs once when it
-- comes back, and a restart never runs one twice.
CREATE TABLE automation_schedule (
    ruleId   TEXT NOT NULL PRIMARY KEY REFERENCES automation_rule(id) ON DELETE CASCADE,
    lastSlot INTEGER NOT NULL
) STRICT;

-- The due date a due-date rule last fired on for an item, so it fires once per
-- item per due date, and again when the due date changes.
CREATE TABLE automation_due_fired (
    ruleId  TEXT NOT NULL REFERENCES automation_rule(id) ON DELETE CASCADE,
    issueId TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    dueDate TEXT NOT NULL,
    PRIMARY KEY (ruleId, issueId)
) STRICT;

CREATE INDEX automation_due_fired_issue ON automation_due_fired (issueId);
