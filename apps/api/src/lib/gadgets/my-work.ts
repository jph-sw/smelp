import * as v from "valibot";
import { findMyIssuePage } from "../../routes/issues";
import { defineGadget } from "./types";

/** The viewer's open assigned items, the Assigned list of My work. */
export const myWorkGadget = defineGadget({
	config: v.object({
		limit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50)),
	}),
	defaultSize: { width: 2, height: 2 },
	async run({ userId, workspace }, config) {
		// A reader from outside the workspace has no assigned items here.
		if (userId === null) return { items: [], more: false };
		const page = await findMyIssuePage(userId, workspace.id, "assigned", {
			limit: config.limit,
		});
		return { items: page.items, more: page.next !== null };
	},
});
