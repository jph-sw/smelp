import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DB, databasePath, Utils } from "@smelp/db";
import { attachmentsPath } from "./attachments";
import { attachmentsOf, backupsDirectory, createBackup } from "./backup";
import { latestSendTime } from "./email-digest";

const sql = new DB().sqlite;
const utils = new Utils();

const HOUR_MS = 60 * 60 * 1000;

export type BackupSchedule = {
	frequency: "off" | "hourly" | "daily";
	/** The local hour a daily backup runs, 0 to 23, in timeZone. */
	hour: number;
	timeZone: string;
	/** How many scheduled backups to keep. */
	keep: number;
};

export type LastBackup = {
	at: number;
	ok: boolean;
	file?: string;
	bytes?: number;
	error?: string;
};

// A default install backs itself up once a night and keeps a week of history.
const DEFAULT_SCHEDULE: BackupSchedule = {
	frequency: "daily",
	hour: 3,
	timeZone: "UTC",
	keep: 7,
};

// Scheduled backups get their own prefix, so pruning never deletes one someone
// took by hand with `bun run backup`.
const SCHEDULED_PREFIX = "smelp-scheduled-";
const SCHEDULED_FILE = /^smelp-scheduled-.+\.sqlite$/;

type Key = "backupSchedule" | "backupLast" | "backupDueAfter";

async function read<T>(key: Key): Promise<T | undefined> {
	const row = (
		await sql`SELECT value FROM instance_setting WHERE key = ${key}`
	)[0] as { value: string } | undefined;
	return row ? (JSON.parse(row.value) as T) : undefined;
}

async function write(key: Key, value: unknown) {
	await sql`
		INSERT INTO instance_setting (key, value) VALUES (${key}, ${JSON.stringify(value)})
		ON CONFLICT (key) DO UPDATE SET value = excluded.value
	`;
}

export async function backupSchedule(): Promise<BackupSchedule> {
	return {
		...DEFAULT_SCHEDULE,
		...(await read<BackupSchedule>("backupSchedule")),
	};
}

// The clock restarts, so a new schedule waits for its next time rather than
// backing up straight away.
export async function changeBackupSchedule(
	schedule: BackupSchedule,
	now = Date.now(),
) {
	await write("backupSchedule", schedule);
	await write("backupDueAfter", now);
	return backupSchedule();
}

export const lastBackup = () => read<LastBackup>("backupLast");

/** The newest time a backup was due at or before now. */
export function latestBackupTime(now: number, schedule: BackupSchedule) {
	if (schedule.frequency === "off") return Number.NEGATIVE_INFINITY;
	if (schedule.frequency === "hourly") return now - (now % HOUR_MS);
	return latestSendTime(now, { ...schedule, frequency: "daily", weekday: 0 });
}

const stamp = (at: number) => new Date(at).toISOString().replace(/[:.]/g, "-");

/**
 * Takes a backup into the backups folder and records how it went for the
 * instance admin page. Failures are logged and recorded, not thrown.
 */
export async function takeBackup(
	options: { now?: number; prefix?: string } = {},
): Promise<LastBackup> {
	const now = options.now ?? Date.now();
	const database = databasePath();
	const name = `${options.prefix ?? "smelp-"}${stamp(now)}.sqlite`;
	let result: LastBackup;
	try {
		const { file, bytes } = createBackup(
			database,
			path.join(backupsDirectory(database), name),
			attachmentsPath(),
		);
		result = { at: now, ok: true, file: path.basename(file), bytes };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		utils.logger.error(`Backup failed: ${message}`);
		result = { at: now, ok: false, error: message };
	}
	await write("backupLast", result);
	return result;
}

/** Removes the oldest scheduled backups beyond keep, with their attachments. */
export function pruneScheduledBackups(keep: number) {
	const directory = backupsDirectory(databasePath());
	let entries: string[];
	try {
		entries = readdirSync(directory);
	} catch {
		return [];
	}
	// The timestamp in the name sorts in time order.
	const old = entries
		.filter((name) => SCHEDULED_FILE.test(name))
		.sort()
		.reverse()
		.slice(keep);
	for (const name of old) {
		const file = path.join(directory, name);
		rmSync(attachmentsOf(file), { recursive: true, force: true });
		rmSync(file, { force: true });
	}
	// Left behind by a backup that was interrupted, such as by a restart.
	for (const name of entries) {
		if (name.startsWith(SCHEDULED_PREFIX) && name.endsWith(".partial")) {
			rmSync(path.join(directory, name), { recursive: true, force: true });
		}
	}
	return old;
}

let running: Promise<void> | null = null;
let firstCheck: number | undefined;

/** Takes a scheduled backup if one has come due since the last one. Tests pass their own now. */
export function runDueBackup(now = Date.now()) {
	firstCheck ??= now;
	running ??= (async () => {
		try {
			const schedule = await backupSchedule();
			// Until the first scheduled backup, the clock starts when this process
			// did, so a fresh install doesn't back up the moment it starts. Only a
			// backup writes, so checking never waits on the database's write lock.
			const dueAfter = (await read<number>("backupDueAfter")) ?? firstCheck;
			if (latestBackupTime(now, schedule) <= dueAfter) return;
			await write("backupDueAfter", now);
			const result = await takeBackup({ now, prefix: SCHEDULED_PREFIX });
			// Only after a good backup, so a run of failures never empties the folder.
			if (result.ok) pruneScheduledBackups(schedule.keep);
		} catch (error) {
			utils.logger.error(
				`Scheduled backup failed: ${error instanceof Error ? error.message : error}`,
			);
		} finally {
			running = null;
		}
	})();
	return running;
}

/** Checks every minute, and once at start for one missed while it was down. */
export function startScheduledBackups() {
	runDueBackup();
	setInterval(() => runDueBackup(), 60 * 1000).unref?.();
}
