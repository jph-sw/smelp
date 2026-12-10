-- The moves a project allows between its states: an item in fromStateId may go
-- to toStateId. A project with no rows allows every move. Deleting a state
-- takes its moves with it.
CREATE TABLE state_transition (
	projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
	fromStateId TEXT NOT NULL REFERENCES state(id) ON DELETE CASCADE,
	toStateId TEXT NOT NULL REFERENCES state(id) ON DELETE CASCADE,
	PRIMARY KEY (fromStateId, toStateId)
);
CREATE INDEX state_transition_project ON state_transition(projectId);
