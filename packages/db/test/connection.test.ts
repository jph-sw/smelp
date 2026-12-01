import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/index";

const directory = mkdtempSync(path.join(tmpdir(), "smelp-db-test-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

let opened = 0;
function freshConnection() {
	const previous = process.env.DATABASE_PATH;
	const file = path.join(directory, `db-${opened++}.sqlite`);
	process.env.DATABASE_PATH = file;
	try {
		return { sql: new DB().sqlite, file };
	} finally {
		process.env.DATABASE_PATH = previous;
	}
}

async function values(sql: DB["sqlite"], table: string) {
	const rows = (await sql.unsafe(`SELECT value FROM ${table}`)) as {
		value: string;
	}[];
	return rows.map((row) => row.value);
}

// A transaction that holds the connection for a while and then rolls back,
// so anything that slipped into it disappears.
const rolledBack = (sql: DB["sqlite"], table: string) =>
	sql
		.begin(async (tx) => {
			await tx.unsafe(`INSERT INTO ${table} VALUES ('rolled back')`);
			await Bun.sleep(80);
			throw new Error("undo");
		})
		.catch(() => {});

describe("a new connection", () => {
	test("has its settings in place before the first query runs", async () => {
		const { sql } = freshConnection();
		const [[foreignKeys], [busyTimeout], [journal]] = await Promise.all([
			sql`PRAGMA foreign_keys`,
			sql`PRAGMA busy_timeout`,
			sql`PRAGMA journal_mode`,
		]);
		expect(foreignKeys).toEqual({ foreign_keys: 1 });
		expect(busyTimeout).toEqual({ timeout: 10000 });
		expect(journal).toEqual({ journal_mode: "wal" });
	});

	test("leaves the database file in WAL mode for other processes", async () => {
		const { sql, file } = freshConnection();
		await sql`CREATE TABLE t (value TEXT)`;
		const other = new Database(file, { readonly: true });
		try {
			expect(other.query("PRAGMA journal_mode").get()).toEqual({
				journal_mode: "wal",
			});
		} finally {
			other.close();
		}
	});
});

describe("the query queue", () => {
	test(".execute() waits for another request's transaction", async () => {
		const { sql } = freshConnection();
		await sql`CREATE TABLE note (value TEXT)`;
		const open = rolledBack(sql, "note");
		await Bun.sleep(10);
		await sql`INSERT INTO note VALUES ('kept')`.execute();
		await open;
		expect(await values(sql, "note")).toEqual(["kept"]);
	});

	test(".values() waits for another request's transaction", async () => {
		const { sql } = freshConnection();
		await sql`CREATE TABLE note (value TEXT)`;
		const open = rolledBack(sql, "note");
		await Bun.sleep(10);
		const returned =
			await sql`INSERT INTO note VALUES ('kept') RETURNING value`.values();
		await open;
		expect(returned).toEqual([["kept"]]);
		expect(await values(sql, "note")).toEqual(["kept"]);
	});

	test("work started in a transaction but run after it ends waits its turn", async () => {
		const { sql } = freshConnection();
		await sql`CREATE TABLE note (value TEXT)`;
		const { promise: release, resolve } = Promise.withResolvers<void>();
		let detached: Promise<unknown> = Promise.resolve();
		await sql.begin(async () => {
			detached = release.then(() => sql`INSERT INTO note VALUES ('detached')`);
		});

		const open = rolledBack(sql, "note");
		await Bun.sleep(10);
		resolve();
		await detached;
		await open;
		expect(await values(sql, "note")).toEqual(["detached"]);
	});
});
