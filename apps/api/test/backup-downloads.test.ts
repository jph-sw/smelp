import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { DB, databasePath } = await import("@smelp/db");
const { backupsDirectory } = await import("../src/lib/backup");
const { backupAttachmentsResponse, backupDownloadResponse } = await import(
	"../src/lib/backup-downloads"
);
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const directory = backupsDirectory(databasePath());

async function signUp(email: string, ip: string) {
	// Other test files share this database, so this may not be the first account.
	await sql`UPDATE instance_setting SET value = 'true' WHERE key = 'signupOpen'`;
	const resHeaders = new Headers();
	const { user } = await createRouterClient(router, {
		context: { headers: new Headers(), ip, resHeaders },
	}).auth.signUp({
		email,
		fullName: email,
		displayName: email,
		password: "correct-horse-battery",
	});
	await sql`UPDATE instance_setting SET value = 'false' WHERE key = 'signupOpen'`;
	const token = resHeaders
		.get("set-cookie")
		?.match(/auth_session=([^;]+)/)?.[1];
	const headers = new Headers({
		cookie: `auth_session=${decodeURIComponent(token ?? "")}`,
	});
	return {
		user,
		headers,
		client: createRouterClient(router, {
			context: { headers, ip, resHeaders: new Headers() },
		}),
	};
}

const get = (headers: Headers, url = "http://smelp.test/") =>
	new Request(url, { headers });

let admin: Awaited<ReturnType<typeof signUp>>;
let member: Awaited<ReturnType<typeof signUp>>;

beforeAll(async () => {
	rmSync(directory, { recursive: true, force: true });
	admin = await signUp("download-admin@example.test", "192.0.2.211");
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${admin.user.id}`;
	member = await signUp("download-member@example.test", "192.0.2.212");
});

describe("backing up from the instance admin page", () => {
	test("an admin backs up now and downloads a valid SQLite database", async () => {
		const { last, files } = await admin.client.instance.backUpNow();
		expect(last?.ok).toBe(true);
		expect(files.map((file) => file.name)).toContain(last?.file as string);
		expect((await admin.client.instance.backups()).files[0]?.name).toBe(
			last?.file as string,
		);

		const response = await backupDownloadResponse(
			get(admin.headers),
			last?.file as string,
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(response.headers.get("Content-Disposition")).toBe(
			`attachment; filename="${last?.file}"`,
		);

		const folder = mkdtempSync(path.join(tmpdir(), "smelp-download-"));
		const saved = path.join(folder, "backup.sqlite");
		writeFileSync(saved, new Uint8Array(await response.arrayBuffer()));
		const db = new Database(saved, { readonly: true });
		try {
			expect(db.query("PRAGMA integrity_check").get()).toEqual({
				integrity_check: "ok",
			});
			expect(
				db.query("SELECT COUNT(*) AS n FROM auth_user").get(),
			).toMatchObject({ n: expect.any(Number) });
		} finally {
			db.close();
			rmSync(folder, { recursive: true, force: true });
		}
	});

	test("anyone else gets a 403, or a 401 when signed out", async () => {
		const name = (await admin.client.instance.backups()).files[0]
			?.name as string;
		expect(
			(await backupDownloadResponse(get(member.headers), name)).status,
		).toBe(403);
		expect(
			(await backupAttachmentsResponse(get(member.headers), name)).status,
		).toBe(403);
		expect(
			(await backupDownloadResponse(get(new Headers()), name)).status,
		).toBe(401);
		await expect(member.client.instance.backUpNow()).rejects.toThrow();
		await expect(member.client.instance.backups()).rejects.toThrow();
	});

	test("only backup files in the backups folder can be downloaded", async () => {
		for (const name of [
			"../test.sqlite",
			"..%2Ftest.sqlite",
			"notes.txt",
			".sqlite",
			"missing.sqlite",
		]) {
			expect(
				(await backupDownloadResponse(get(admin.headers), name)).status,
			).toBe(404);
		}
	});

	test("a backup's attachments download as a tar that unpacks beside it", async () => {
		const name = "smelp-with-files.sqlite";
		writeFileSync(path.join(directory, name), "");
		const folder = path.join(directory, `${name}.attachments`);
		mkdirSync(folder, { recursive: true });
		const files = {
			"0b6f3c3e-5f43-4c55-8f86-1f1b5c1b1a01": "hello",
			"0b6f3c3e-5f43-4c55-8f86-1f1b5c1b1a02": "x".repeat(1500),
		};
		for (const [key, text] of Object.entries(files)) {
			writeFileSync(path.join(folder, key), text);
		}
		writeFileSync(path.join(folder, "not-an-attachment"), "secret");

		const listed = (await admin.client.instance.backups()).files.find(
			(file) => file.name === name,
		);
		expect(listed?.attachments).toBe(2);

		const response = await backupAttachmentsResponse(get(admin.headers), name);
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("application/x-tar");
		expect(response.headers.get("Cache-Control")).toBe("no-store");

		const out = mkdtempSync(path.join(tmpdir(), "smelp-untar-"));
		try {
			const tarFile = path.join(out, "attachments.tar");
			writeFileSync(tarFile, new Uint8Array(await response.arrayBuffer()));
			const untar = Bun.spawnSync(["tar", "-xf", tarFile, "-C", out]);
			expect(untar.exitCode).toBe(0);
			for (const [key, text] of Object.entries(files)) {
				expect(
					readFileSync(path.join(out, `${name}.attachments`, key), "utf8"),
				).toBe(text);
			}
			expect(
				Bun.file(path.join(out, `${name}.attachments`, "not-an-attachment"))
					.size,
			).toBe(0);
		} finally {
			rmSync(out, { recursive: true, force: true });
		}

		const plain = "smelp-without-files.sqlite";
		writeFileSync(path.join(directory, plain), "");
		expect(
			(await backupAttachmentsResponse(get(admin.headers), plain)).status,
		).toBe(404);
	});

	test("backing up now is rate limited", async () => {
		// One backup was taken above, and the limit is five in fifteen minutes.
		for (let run = 0; run < 4; run += 1) {
			await admin.client.instance.backUpNow();
		}
		await expect(admin.client.instance.backUpNow()).rejects.toThrow(
			/Too many attempts/,
		);
	});
});
