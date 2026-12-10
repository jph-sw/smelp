-- A state can ask for sign-off: an item in it can't move on to a later state
-- until `required` approvers approved it. Approvers are the people named in
-- state_approver, plus the project's admins when `admins` is 1. A state with no
-- row here needs no approval.
CREATE TABLE state_approval_rule (
    stateId   TEXT NOT NULL PRIMARY KEY REFERENCES state(id) ON DELETE CASCADE,
    required  INTEGER NOT NULL CHECK (required BETWEEN 1 AND 20),
    admins    INTEGER NOT NULL DEFAULT 0 CHECK (admins IN (0, 1)),
    updatedAt INTEGER NOT NULL
) STRICT;

CREATE TABLE state_approver (
    stateId TEXT NOT NULL REFERENCES state_approval_rule(stateId) ON DELETE CASCADE,
    userId  TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    PRIMARY KEY (stateId, userId)
) STRICT;

-- One approver's current decision on an item in a state. Deciding again replaces
-- it. The rows go when the item leaves the state, so coming back asks again;
-- the timeline keeps every decision.
CREATE TABLE issue_approval (
    issueId   TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    stateId   TEXT NOT NULL REFERENCES state(id) ON DELETE CASCADE,
    userId    TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    decision  TEXT NOT NULL CHECK (decision IN ('approved', 'declined')),
    comment   TEXT,
    createdAt INTEGER NOT NULL,
    PRIMARY KEY (issueId, stateId, userId)
) STRICT;

CREATE INDEX issue_approval_user ON issue_approval (userId);
