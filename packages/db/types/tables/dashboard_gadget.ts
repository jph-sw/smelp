export type dashboard_gadget = {
	id: string;
	dashboardId: string;
	/** A key of the API's gadget registry, like "workItems". */
	type: string;
	title: string;
	/** The type's settings, as JSON. */
	config: string;
	/** Order on the dashboard's grid, from 0. */
	position: number;
	/** Grid columns, 1 to 4. */
	width: number;
	/** Grid rows, 1 to 4. */
	height: number;
	createdAt: number;
	updatedAt: number;
};
