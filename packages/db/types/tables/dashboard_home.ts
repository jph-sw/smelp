export type dashboard_home = {
	workspaceId: string;
	userId: string;
	/** The dashboard home opens on, or null for the regular workspace page. */
	dashboardId: string | null;
	updatedAt: number;
};
