/** A move a project allows: an item in fromStateId may go to toStateId. A project with none allows every move. */
export type state_transition = {
	projectId: string;
	fromStateId: string;
	toStateId: string;
};
