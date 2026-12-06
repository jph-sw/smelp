import * as v from "valibot";
import { workspaceFeed } from "../../routes/activity-feed";
import {
	PROJECT_UNAVAILABLE,
	ProjectId,
	readableProjects,
	unavailable,
} from "./projects";
import { defineGadget } from "./types";

/** The newest events of the workspace activity feed, for some projects or all. */
export const activityGadget = defineGadget({
	config: v.object({
		// Empty means every project the viewer can see.
		projectIds: v.pipe(v.array(ProjectId), v.maxLength(20)),
		limit: v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(50)),
	}),
	defaultSize: { width: 2, height: 3 },
	async run(context, config) {
		const { userId } = context;
		if (userId === null) {
			return unavailable("Activity is for the workspace's members.");
		}
		let projectIds: string[] | undefined;
		let hidden = 0;
		if (config.projectIds.length > 0) {
			const projects = await readableProjects(context, config.projectIds);
			if (projects.length === 0) {
				return unavailable(
					config.projectIds.length === 1
						? PROJECT_UNAVAILABLE
						: "None of these projects are available to you.",
				);
			}
			projectIds = projects.map((project) => project.id);
			hidden = new Set(config.projectIds).size - projects.length;
		}
		const feed = await workspaceFeed(userId, context.workspace, {
			projectIds,
			limit: config.limit,
		});
		if (!feed) {
			return unavailable("Activity is for the workspace's members.");
		}
		return {
			available: true as const,
			events: feed.events,
			more: feed.next !== null,
			hidden,
		};
	},
});
