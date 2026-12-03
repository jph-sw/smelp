import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { DB, databasePath } = await import("@smelp/db");
const { backupsDirectory } = await import("../src/lib/backup");
const {
	changeBackupSchedule,
	lastBackup,
	latestBackupTime,
	runDueBackup,
	takeBackup,
} = await import("../src/lib/scheduled-backups");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const directory = backupsDirectory(databasePath());
const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 3, 10, 0, 0);

const files = () =>
	existsSync(directory)
		? readdirSync(directory)
				.filter((name) => name.endsWith(".sqlite"))
				.sort()
		: [];

beforeEach(async () => {
	rmSync(directory, { recursive: true, force: true });
	await sql`DELETE FROM instance_setting WHERE key LIKE 'backup%'`;
});

describe("scheduled backups", () => {
	test("an hourly schedule keeping 3 leaves the three newest after five runs", async () => {
		await changeBackupSchedule(
			{
				frequency: "hourly",
				hour: 0,
				timeZone: "UTC",
				keep: 3,
			},
			START - 1,
		);

		for (let run = 0; run < 5; run += 1) {
			await runDueBackup(START + run * HOUR + 30_000);
			// Nothing more is due later in the same hour.
			await runDueBackup(START + run * HOUR + 20 * 60_000);
		}

		expect(files()).toEqual(
			[2, 3, 4].map(
				(run) =>
					`smelp-scheduled-${new Date(START + run * HOUR + 30_000)
						.toISOString()
						.replace(/[:.]/g, "-")}.sqlite`,
			),
		);
		expect((await lastBackup())?.ok).toBe(true);
	});

	test("a daily schedule runs once, at its hour in its time zone", async () => {
		await changeBackupSchedule(
			{
				frequency: "daily",
				hour: 3,
				timeZone: "Europe/Berlin",
				keep: 7,
			},
			Date.UTC(2026, 11, 2, 12),
		);
		// 03:00 in Berlin in December is 02:00 UTC.
		const due = Date.UTC(2026, 11, 3, 2, 0, 0);
		expect(
			latestBackupTime(due + 1, {
				frequency: "daily",
				hour: 3,
				timeZone: "Europe/Berlin",
				keep: 7,
			}),
		).toBe(due);

		await runDueBackup(due - 60_000);
		await runDueBackup(due - 1);
		expect(files()).toHaveLength(0);
		await runDueBackup(due + 60_000);
		await runDueBackup(due + 2 * HOUR);
		expect(files()).toHaveLength(1);
	});

	test("nothing runs while the schedule is off", async () => {
		await changeBackupSchedule(
			{
				frequency: "off",
				hour: 3,
				timeZone: "UTC",
				keep: 3,
			},
			START - 1,
		);
		await runDueBackup(START);
		await runDueBackup(START + 48 * HOUR);
		expect(files()).toEqual([]);
	});

	test("backups taken by hand are never pruned", async () => {
		await changeBackupSchedule(
			{
				frequency: "hourly",
				hour: 0,
				timeZone: "UTC",
				keep: 1,
			},
			START - 1,
		);
		await takeBackup({ now: START - 2 * HOUR });
		await runDueBackup(START + 1);
		await runDueBackup(START + HOUR + 1);
		expect(files()).toHaveLength(2);
		expect(files()[0]).toStartWith("smelp-2026");
	});

	test("a failed backup is recorded and prunes nothing", async () => {
		await changeBackupSchedule(
			{
				frequency: "hourly",
				hour: 0,
				timeZone: "UTC",
				keep: 1,
			},
			START - 1,
		);
		await runDueBackup(START + 1);
		expect(files()).toHaveLength(1);
		// A file already at the next backup's name makes it fail.
		const clash = `smelp-scheduled-${new Date(START + HOUR + 1)
			.toISOString()
			.replace(/[:.]/g, "-")}.sqlite`;
		writeFileSync(path.join(directory, clash), "");

		await runDueBackup(START + HOUR + 1);
		const last = await lastBackup();
		expect(last?.ok).toBe(false);
		expect(last?.error).toContain("already exists");
		expect(files()).toHaveLength(2);
	});
});

describe("the backups setting", () => {
	test("an instance admin can read and change it", async () => {
		// Other test files share this database, so this may not be the first account.
		await sql`UPDATE instance_setting SET value = 'true' WHERE key = 'signupOpen'`;
		const resHeaders = new Headers();
		const { user } = await createRouterClient(router, {
			context: { headers: new Headers(), ip: "192.0.2.201", resHeaders },
		}).auth.signUp({
			email: "backup-admin@example.test",
			fullName: "Admin",
			displayName: "Admin",
			password: "correct-horse-battery",
		});
		await sql`UPDATE instance_setting SET value = 'false' WHERE key = 'signupOpen'`;
		await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${user.id}`;
		const token = resHeaders
			.get("set-cookie")
			?.match(/auth_session=([^;]+)/)?.[1];
		const admin = createRouterClient(router, {
			context: {
				headers: new Headers({
					cookie: `auth_session=${decodeURIComponent(token ?? "")}`,
				}),
				ip: "192.0.2.202",
				resHeaders: new Headers(),
			},
		});

		expect(await admin.instance.backups()).toEqual({
			schedule: { frequency: "daily", hour: 3, timeZone: "UTC", keep: 7 },
			last: null,
			files: [],
			offsite: {
				source: null,
				endpoint: "",
				bucket: "",
				region: "",
				prefix: "",
				accessKeyIdSet: false,
				secretAccessKeySet: false,
				uploading: false,
				last: null,
			},
		});
		const schedule = {
			frequency: "hourly" as const,
			hour: 5,
			timeZone: "Europe/Berlin",
			keep: 24,
		};
		expect((await admin.instance.updateBackups(schedule)).schedule).toEqual(
			schedule,
		);
		await expect(
			admin.instance.updateBackups({ ...schedule, keep: 0 }),
		).rejects.toThrow();
	});

	test("is for instance admins only", async () => {
		const client = createRouterClient(router, {
			context: {
				headers: new Headers(),
				ip: "192.0.2.200",
				resHeaders: new Headers(),
			},
		});
		await expect(client.instance.backups()).rejects.toThrow();
		await expect(
			client.instance.updateBackups({
				frequency: "off",
				hour: 0,
				timeZone: "UTC",
				keep: 1,
			}),
		).rejects.toThrow();
	});
});
