-- The due date each assignee was last reminded about, per work item, so a
-- reminder goes out at most once per item per due date. Moving the due date or
-- handing the item to someone else makes a new reminder due.
CREATE TABLE due_reminder (
    issueId  TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    userId   TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    dueDate  TEXT NOT NULL,
    PRIMARY KEY (issueId, userId)
) STRICT, WITHOUT ROWID;

CREATE INDEX due_reminder_userId ON due_reminder (userId);

-- The reminder check looks for assigned items due in the next day or so.
CREATE INDEX issue_dueDate ON issue (dueDate) WHERE dueDate IS NOT NULL AND assignee IS NOT NULL;
