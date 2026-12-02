import { Database } from "bun:sqlite";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { DB, databasePath, type tables, Utils } from "@smelp/db";
import type { BunFile, SQL } from "bun";

export class Migrator {
	private sql: SQL;
	private migrations_folder: string;
	private utils: Utils;

	constructor(migrationsFolder = "./migrations/") {
		this.sql = new DB().sqlite;
		this.migrations_folder = migrationsFolder;
		this.utils = new Utils();
	}

	// Runs through bun:sqlite because SQL.file() can stop after a file's first
	// statement and still report success. A failure rolls the whole file back and
	// stops the boot, so a half-applied migration is never recorded as done.
	// BEGIN IMMEDIATE takes the write lock up front, so a lock held by another
	// process (a backup, a second instance) is waited out by busy_timeout instead
	// of failing at once.
	private async apply(
		file: BunFile,
		schemaMigration: tables["schema_migrations"],
	) {
		const contents = await file.text();
		const db = new Database(databasePath());

		try {
			// Off already by default. Stated so a migration that rebuilds a table can
			// DROP it without cascading into the tables that reference it.
			db.run("PRAGMA foreign_keys = OFF");
			db.run("PRAGMA busy_timeout = 10000");
			db.run("BEGIN IMMEDIATE");
			db.run(contents);
			db.query(
				"INSERT INTO schema_migrations (id, name, checksum, applied_at, execution_ms) VALUES (?, ?, ?, ?, ?)",
			).run(
				schemaMigration.id,
				schemaMigration.name,
				schemaMigration.checksum,
				schemaMigration.applied_at,
				schemaMigration.execution_ms,
			);
			db.run("COMMIT");
		} catch (error) {
			if (db.inTransaction) db.run("ROLLBACK");
			this.utils.logger.fatal(`Migration ${schemaMigration.name} failed`);
			throw error;
		} finally {
			db.close();
		}
	}

	async up() {
		await this.sql`CREATE TABLE IF NOT EXISTS schema_migrations (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,          -- "create_users"
      checksum      TEXT NOT NULL,          -- sha256 of file content
      applied_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      execution_ms  INTEGER
    );`;

		let files = await this.migrationFiles();

		files = files
			.filter((f) => /^\d+_/.test(f))
			.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

		this.utils.logger.debug(`found ${files.length} migration/s`);

		if (files.length <= 0) throw Error("No migrations present");

		const applied = new Map<string, Set<string>>();
		for (const row of await this.executed()) {
			const checksums = applied.get(row.name) ?? new Set();
			checksums.add(row.checksum);
			applied.set(row.name, checksums);
		}

		for (const fileName of files) {
			const file = Bun.file(path.join(this.migrations_folder, fileName));
			const checksum = await this.utils.checksumFile(file);

			// Matched by name: an edited file must not look like a new migration and run
			// again on a database that already has it.
			const recorded = applied.get(fileName);
			if (recorded) {
				if (!recorded.has(checksum)) {
					throw new Error(
						`Migration ${fileName} was edited after it was applied (recorded checksum ${[...recorded].join(", ")}, file now ${checksum}). Restore the file and put the change in a new migration from \`bun run migrate:new\`.`,
					);
				}
				this.utils.logger.debug(`${fileName} has already been executed`);
				continue;
			}

			this.utils.logger.debug(`executing ${fileName}`);

			const schemaMigration: tables["schema_migrations"] = {
				id: crypto.randomUUID(),
				name: fileName,
				checksum: checksum,
				applied_at: Date.now(),
				execution_ms: 0,
			};

			await this.apply(file, schemaMigration);
			applied.set(fileName, new Set([checksum]));
		}
	}

	// Resolved against the working directory, so the message names the exact
	// place a relative folder like "./migrations/" was looked for.
	private async migrationFiles() {
		try {
			return await readdir(this.migrations_folder);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			throw new Error(
				`Migrations folder not found at ${path.resolve(this.migrations_folder)}. Start smelp from the directory that contains it.`,
			);
		}
	}

	pending() {}

	async executed() {
		const rows = (await this
			.sql`SELECT * FROM schema_migrations`) as tables["schema_migrations"][];

		return rows;
	}
}
