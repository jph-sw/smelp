-- Who may move work items into a state. 'everyone' is anyone who can write in
-- the project, as before. 'admins' is project admins only, 'assignee' adds the
-- item's assignee, and 'members' adds the people listed in state_mover. Project
-- admins may always move items, and so may forge and automation rules.
ALTER TABLE state ADD COLUMN movableBy TEXT NOT NULL DEFAULT 'everyone'
    CHECK (movableBy IN ('everyone', 'admins', 'assignee', 'members'));

CREATE TABLE state_mover (
    stateId TEXT NOT NULL REFERENCES state(id) ON DELETE CASCADE,
    userId  TEXT NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
    PRIMARY KEY (stateId, userId)
) STRICT;

CREATE INDEX state_mover_user ON state_mover (userId);
