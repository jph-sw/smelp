import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { cycleBurnupOf, summarizeCycles } from "../../routes/cycle";
import { todayUtc } from "../cycle-snapshot";
import {
	PROJECT_UNAVAILABLE,
	ProjectId,
	projectRef,
	readableProjects,
	unavailable,
} from "./projects";
import { defineGadget } from "./types";

const sql = new DB().sqlite;

/** One cycle's progress and burn-up, the same numbers as its cycle page. */
export const cycleGadget = defineGadget({
	config: v.object({
		projectId: ProjectId,
		// "current" follows whichever cycle is running.
		cycleId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
	}),
	defaultSize: { width: 2, height: 2 },
	async run(context, config) {
		const [project] = await readableProjects(context, [config.projectId]);
		if (!project) return unavailable(PROJECT_UNAVAILABLE);

		// Status comes from today in UTC, the same as on the Cycles tab.
		const today = todayUtc();
		const current = config.cycleId === "current";
		const cycle = (
			current
				? await sql`
						SELECT * FROM cycle
						WHERE projectId = ${project.id}
							AND startDate <= ${today} AND endDate >= ${today}
					`
				: await sql`
						SELECT * FROM cycle
						WHERE id = ${config.cycleId} AND projectId = ${project.id}
					`
		)[0] as tables["cycle"] | undefined;
		if (!cycle) {
			return current
				? {
						available: true as const,
						project: projectRef(project),
						cycle: null,
						burnup: null,
					}
				: unavailable("This cycle is gone.");
		}
		const [[summary], burnup] = await Promise.all([
			summarizeCycles([cycle]),
			cycleBurnupOf(cycle, today),
		]);
		return {
			available: true as const,
			project: projectRef(project),
			cycle: summary ?? null,
			burnup,
		};
	},
});
