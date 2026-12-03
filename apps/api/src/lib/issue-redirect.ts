import { DB, type tables } from "@smelp/db";

const sql = new DB().sqlite;

/** The current key of an item that may have moved: the key itself, or where it went. */
export async function currentIssueId(key: string) {
	const [moved] = (await sql`
		SELECT issueId FROM issue_key_redirect WHERE oldId = ${key}
	`) as Pick<tables["issue_key_redirect"], "issueId">[];
	return moved?.issueId ?? key;
}

/** Where each of these keys went, for those that belong to items that moved. */
export async function movedIssueIds(keys: string[]) {
	if (keys.length === 0) return new Map<string, string>();
	const rows = (await sql`
		SELECT oldId, issueId FROM issue_key_redirect WHERE oldId IN ${sql(keys)}
	`) as Pick<tables["issue_key_redirect"], "oldId" | "issueId">[];
	return new Map(rows.map((row) => [row.oldId, row.issueId]));
}
