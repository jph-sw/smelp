import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import type { GadgetContext } from "./types";

const sql = new DB().sqlite;

/** Where a gadget's items come from: its own query or a saved search. */
export const sourceEntries = {
	// The same bound as issues.search, which runs it.
	query: v.pipe(v.string(), v.trim(), v.maxLength(200)),
	// When set, the gadget runs that saved search's current query instead.
	savedSearchId: v.nullable(v.pipe(v.string(), v.maxLength(100))),
};

export const hasSource = <
	Config extends { query: string; savedSearchId: string | null },
>(
	label: string,
) =>
	v.check<Config, string>(
		(config) => config.query !== "" || config.savedSearchId !== null,
		`A ${label} gadget needs a search query or a saved search.`,
	);

/** The query a gadget runs for this viewer, and the saved search's name. */
export async function gadgetQuery(
	{ userId, workspace }: GadgetContext,
	config: { query: string; savedSearchId: string | null },
): Promise<{ query: string; savedSearchName: string | null }> {
	if (config.savedSearchId === null) {
		return { query: config.query, savedSearchName: null };
	}
	// The viewer's own saved search, or a shared one, like the sidebar.
	const search = (
		await sql`
			SELECT * FROM saved_search
			WHERE id = ${config.savedSearchId}
				AND workspaceId = ${workspace.id}
				AND (shared = 1 OR userId = ${userId})
		`
	)[0] as tables["saved_search"] | undefined;
	if (!search) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The saved search this gadget shows is gone or not shared.",
		});
	}
	return { query: search.query, savedSearchName: search.name };
}
