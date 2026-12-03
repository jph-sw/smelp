import { DB, type tables, Utils } from "@smelp/db";
import { removeAttachmentFiles } from "./attachments";

const sql = new DB().sqlite;
const utils = new Utils();

/** How long a deleted work item stays in its project's trash before it's deleted for good. */
export const TRASH_DAYS = 30;
const TRASH_MS = TRASH_DAYS * 24 * 60 * 60 * 1000;

/**
 * Deletes for good the items that have been in the trash longer than
 * TRASH_DAYS, with their comments, links and files. Tests pass their own now.
 */
export async function purgeTrash(now = Date.now()) {
	const cutoff = now - TRASH_MS;
	const { purged, files } = await sql.begin("IMMEDIATE", async (tx) => {
		const items = (await tx`
			SELECT id FROM issue WHERE deletedAt IS NOT NULL AND deletedAt <= ${cutoff}
		`) as Pick<tables["issue"], "id">[];
		if (items.length === 0) return { purged: 0, files: [] as string[] };
		const ids = items.map((item) => item.id);
		const files = (
			(await tx`
				SELECT storageKey FROM attachment WHERE issueId IN ${tx(ids)}
			`) as Pick<tables["attachment"], "storageKey">[]
		).map((row) => row.storageKey);
		await tx`DELETE FROM issue WHERE id IN ${tx(ids)}`;
		return { purged: ids.length, files };
	});
	await removeAttachmentFiles(files);
	return purged;
}

/** Empties old items out of the trash now and then every hour. */
export function startTrashPurge() {
	const run = () =>
		purgeTrash()
			.then((purged) => {
				if (purged > 0) {
					utils.logger.info(`Deleted ${purged} work item(s) from the trash`);
				}
			})
			.catch((error) => utils.logger.warn("Emptying the trash failed", error));
	run();
	setInterval(run, 60 * 60 * 1000).unref?.();
}
