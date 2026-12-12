import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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

describe("closing connections", () => {
	test("close() waits for queued work, checkpoints WAL files, and drops the cached connection", async () => {
		const { sql, file } = freshConnection();
		await sql`CREATE TABLE note (value TEXT)`;
		let finished = false;
		const slowWrite = sql.begin(async (tx) => {
			await tx`INSERT INTO note VALUES ('before close')`;
			await Bun.sleep(60);
			finished = true;
		});
		await Bun.sleep(10);

		await sql.close();
		expect(finished).toBe(true);
		expect(existsSync(`${file}-wal`)).toBe(false);
		expect(existsSync(`${file}-shm`)).toBe(false);
		await slowWrite;

		const previous = process.env.DATABASE_PATH;
		process.env.DATABASE_PATH = file;
		try {
			const reopened = new DB().sqlite;
			expect(reopened).not.toBe(sql);
			expect(await values(reopened, "note")).toEqual(["before close"]);
			await reopened.close();
		} finally {
			process.env.DATABASE_PATH = previous;
		}
	});

	// DB.close() closes every connection in the process, so it runs in a child
	// process. Here it would also close the connection other test files share.
	test("DB.close() closes open connections cleanly", async () => {
		const file = path.join(directory, `db-${opened++}.sqlite`);
		const script = `
			import { existsSync } from "node:fs";
			import { DB } from ${JSON.stringify(path.join(import.meta.dir, "../src/index"))};
			const sql = new DB().sqlite;
			await sql\`CREATE TABLE note (value TEXT)\`;
			await sql\`INSERT INTO note VALUES ('saved')\`;
			const before = existsSync(process.env.DATABASE_PATH + "-wal");
			await DB.close();
			console.log(JSON.stringify({
				before,
				wal: existsSync(process.env.DATABASE_PATH + "-wal"),
				shm: existsSync(process.env.DATABASE_PATH + "-shm"),
			}));
		`;
		const child = Bun.spawn([process.execPath, "-e", script], {
			env: { ...process.env, DATABASE_PATH: file },
			stdout: "pipe",
			stderr: "inherit",
		});
		const output = await new Response(child.stdout).text();
		expect(await child.exited).toBe(0);
		expect(JSON.parse(output.trim().split("\n").at(-1) ?? "")).toEqual({
			before: true,
			wal: false,
			shm: false,
		});
	});
});
