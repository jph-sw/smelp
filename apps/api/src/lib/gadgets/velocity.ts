import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { summarizeCycles } from "../../routes/cycle";
import {
	PROJECT_UNAVAILABLE,
	ProjectId,
	projectRef,
	readableProjects,
	unavailable,
} from "./projects";
import { defineGadget } from "./types";

const sql = new DB().sqlite;

/** A project's completed cycles, committed against completed, as on its Cycles tab. */
export const velocityGadget = defineGadget({
	config: v.object({
		projectId: ProjectId,
		count: v.pipe(v.number(), v.integer(), v.minValue(3), v.maxValue(12)),
	}),
	defaultSize: { width: 2, height: 2 },
	async run(context, config) {
		const [project] = await readableProjects(context, [config.projectId]);
		if (!project) return unavailable(PROJECT_UNAVAILABLE);
		const cycles = (await sql`
			SELECT * FROM cycle WHERE projectId = ${project.id}
			ORDER BY startDate, rowid
		`) as tables["cycle"][];
		const summaries = await summarizeCycles(cycles);
		return {
			available: true as const,
			project: projectRef(project),
			// Oldest first, like findCycles, so the web app's average reads the same.
			cycles: summaries.filter((cycle) => cycle.status === "completed"),
		};
	},
});
