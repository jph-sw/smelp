import { DB } from "@smelp/db";
import * as v from "valibot";
import {
	type Bucket,
	countsBy,
	DAY_MS,
	type FlowItem,
	flowsOfDone,
} from "../flow";
import { stateGroupsOf } from "../state-groups";
import {
	PROJECT_UNAVAILABLE,
	ProjectId,
	projectRef,
	readableProjects,
	unavailable,
} from "./projects";
import { defineGadget } from "./types";

const sql = new DB().sqlite;

export const CREATED_COMPLETED_PERIODS = [30, 90] as const;

/**
 * Items created and items done in a project, a day at a time over 30 days or a
 * week at a time over 90. Done means what it means on the Insights page, so
 * the completed total matches its "Done in this period" for the same days.
 */
export const createdCompletedGadget = defineGadget({
	config: v.object({
		projectId: ProjectId,
		days: v.picklist(CREATED_COMPLETED_PERIODS),
	}),
	defaultSize: { width: 2, height: 2 },
	async run(context, config) {
		const [project] = await readableProjects(context, [config.projectId]);
		if (!project) return unavailable(PROJECT_UNAVAILABLE);

		const now = Date.now();
		const from = now - config.days * DAY_MS;
		const bucket: Bucket = config.days === 30 ? "day" : "week";
		const items = (await sql`
			SELECT id, state, createdAt FROM issue
			WHERE projectId = ${project.id} AND deletedAt IS NULL
				AND type NOT IN (
					SELECT name FROM issue_type
					WHERE projectId = ${project.id} AND kind = 'epic'
				)
		`) as FlowItem[];
		const inPeriod = (time: number) => time >= from && time <= now;
		const doneAts = (await flowsOfDone(items, await stateGroupsOf(project.id)))
			.map((flow) => flow.doneAt)
			.filter(
				(doneAt): doneAt is number => doneAt !== null && inPeriod(doneAt),
			);
		const createdAts = items.map((item) => item.createdAt).filter(inPeriod);

		const completed = countsBy(bucket, doneAts, from, now);
		return {
			available: true as const,
			project: projectRef(project),
			bucket,
			points: countsBy(bucket, createdAts, from, now).map((point, i) => ({
				start: point.start,
				created: point.count,
				completed: completed[i]?.count ?? 0,
			})),
			totals: { created: createdAts.length, completed: doneAts.length },
		};
	},
});
