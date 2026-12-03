import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { S3Client } from "bun";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { DB, databasePath } = await import("@smelp/db");
const { attachmentsOf, backupsDirectory } = await import("../src/lib/backup");
const { changeBackupSchedule, runDueBackup, takeBackup } = await import(
	"../src/lib/scheduled-backups"
);
const { copyBackupOffsite, offsiteStatus, saveOffsiteSettings } = await import(
	"../src/lib/offsite-backups"
);
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const directory = backupsDirectory(databasePath());
const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 3, 10, 0, 0);

// Just enough of S3 for Bun's client, path style. Set TEST_S3_ENDPOINT and
// friends to run the same tests against a real service such as MinIO.
const objects = new Map<string, Uint8Array>();
const uploads = new Map<string, Uint8Array[]>();
const FAKE_BUCKET = "backups";
const escapeXml = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fake = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		const url = new URL(request.url);
		const [, bucket, ...rest] = url.pathname.split("/");
		if (bucket !== FAKE_BUCKET) {
			return new Response(
				"<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>",
				{ status: 404 },
			);
		}
		const key = decodeURIComponent(rest.join("/"));
		// Bun switches to a multipart upload for files over 5 MB.
		const uploadId = url.searchParams.get("uploadId");
		if (request.method === "POST" && url.searchParams.has("uploads")) {
			const id = crypto.randomUUID();
			uploads.set(id, []);
			return new Response(
				`<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${escapeXml(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
			);
		}
		if (request.method === "PUT" && uploadId) {
			const parts = uploads.get(uploadId) ?? [];
			parts[Number(url.searchParams.get("partNumber")) - 1] = new Uint8Array(
				await request.arrayBuffer(),
			);
			uploads.set(uploadId, parts);
			return new Response("", { headers: { etag: '"part"' } });
		}
		if (request.method === "POST" && uploadId) {
			const parts = uploads.get(uploadId) ?? [];
			uploads.delete(uploadId);
			objects.set(key, new Uint8Array(await new Blob(parts).arrayBuffer()));
			return new Response(
				`<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${escapeXml(key)}</Key><ETag>"etag"</ETag></CompleteMultipartUploadResult>`,
			);
		}
		if (request.method === "DELETE" && uploadId) {
			uploads.delete(uploadId);
			return new Response(null, { status: 204 });
		}
		if (request.method === "PUT") {
			objects.set(key, new Uint8Array(await request.arrayBuffer()));
			return new Response("", { headers: { etag: '"etag"' } });
		}
		if (request.method === "DELETE") {
			objects.delete(key);
			return new Response(null, { status: 204 });
		}
		if (url.searchParams.get("list-type") === "2") {
			const prefix = url.searchParams.get("prefix") ?? "";
			const keys = [...objects.keys()].filter((k) => k.startsWith(prefix));
			const contents = keys
				.map(
					(k) =>
						`<Contents><Key>${escapeXml(k)}</Key><Size>${objects.get(k)?.length}</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"etag"</ETag></Contents>`,
				)
				.join("");
			return new Response(
				`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${escapeXml(prefix)}</Prefix><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`,
			);
		}
		const body = objects.get(key);
		return body
			? new Response(body)
			: new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
	},
});
afterAll(() => fake.stop(true));

const env = process.env;
const storage = {
	endpoint: env.TEST_S3_ENDPOINT ?? `http://127.0.0.1:${fake.port}`,
	bucket: env.TEST_S3_BUCKET ?? FAKE_BUCKET,
	region: env.TEST_S3_REGION ?? "",
	prefix: `smelp-test-${crypto.randomUUID().slice(0, 8)}/`,
	accessKeyId: env.TEST_S3_ACCESS_KEY_ID ?? "test-access-key",
	secretAccessKey: env.TEST_S3_SECRET_ACCESS_KEY ?? "test-secret-do-not-leak",
};
const bucket = new S3Client({
	endpoint: storage.endpoint,
	bucket: storage.bucket,
	region: storage.region || undefined,
	accessKeyId: storage.accessKeyId,
	secretAccessKey: storage.secretAccessKey,
});

async function remote() {
	const page = await bucket.list({ prefix: storage.prefix });
	return (page.contents ?? [])
		.map((object) => object.key.slice(storage.prefix.length))
		.sort();
}

// Other test files leave attachments in the shared database, so most backups
// here come with a tar too.
const remoteBackups = async () =>
	(await remote()).filter((name) => name.endsWith(".sqlite"));

const scheduledName = (at: number) =>
	`smelp-scheduled-${new Date(at).toISOString().replace(/[:.]/g, "-")}.sqlite`;

beforeEach(async () => {
	rmSync(directory, { recursive: true, force: true });
	await sql`DELETE FROM instance_setting WHERE key LIKE 'backup%'`;
	for (const name of await remote()) await bucket.delete(storage.prefix + name);
	await saveOffsiteSettings(storage);
});

async function signedInAdmin(name: string) {
	await sql`UPDATE instance_setting SET value = 'true' WHERE key = 'signupOpen'`;
	const resHeaders = new Headers();
	const { user } = await createRouterClient(router, {
		context: { headers: new Headers(), ip: "192.0.2.211", resHeaders },
	}).auth.signUp({
		email: `${name}@example.test`,
		fullName: name,
		displayName: name,
		password: "correct-horse-battery",
	});
	await sql`UPDATE instance_setting SET value = 'false' WHERE key = 'signupOpen'`;
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${user.id}`;
	const token = resHeaders
		.get("set-cookie")
		?.match(/auth_session=([^;]+)/)?.[1];
	return createRouterClient(router, {
		context: {
			headers: new Headers({
				cookie: `auth_session=${decodeURIComponent(token ?? "")}`,
			}),
			ip: "192.0.2.212",
			resHeaders: new Headers(),
		},
	});
}

describe("copying backups to S3-compatible storage", () => {
	test("each scheduled backup uploads, and the oldest copy goes past the number to keep", async () => {
		await changeBackupSchedule(
			{ frequency: "hourly", hour: 0, timeZone: "UTC", keep: 2 },
			START - 1,
		);
		const [first, second, third] = [0, 1, 2].map(
			(run) => START + run * HOUR + 30_000,
		) as [number, number, number];

		await runDueBackup(first);
		await runDueBackup(second);
		expect(await remoteBackups()).toEqual([
			scheduledName(first),
			scheduledName(second),
		]);
		const copy = await bucket
			.file(storage.prefix + scheduledName(second))
			.bytes();
		expect(new TextDecoder().decode(copy.subarray(0, 15))).toBe(
			"SQLite format 3",
		);

		await runDueBackup(third);
		expect(await remoteBackups()).toEqual([
			scheduledName(second),
			scheduledName(third),
		]);
		expect((await offsiteStatus()).last).toEqual({
			at: third,
			ok: true,
			file: scheduledName(third),
		});
	});

	test("a backup's attachments upload as a tar beside it, and are pruned with it", async () => {
		const first = await takeBackup({ now: START, prefix: "smelp-scheduled-" });
		const key = "0b0e7a2c-4d1f-4c5b-9a7e-1f2d3c4b5a69";
		const folder = attachmentsOf(path.join(directory, first.file ?? ""));
		mkdirSync(folder, { recursive: true });
		writeFileSync(path.join(folder, key), "attached file");

		await copyBackupOffsite(first.file ?? "", { keep: 1, now: START });
		const tar = `${first.file}.attachments.tar`;
		expect(await remote()).toEqual([first.file ?? "", tar]);
		const bytes = await bucket.file(storage.prefix + tar).bytes();
		const text = new TextDecoder().decode(bytes);
		expect(text).toContain(key);
		expect(text).toContain("attached file");

		const second = await takeBackup({
			now: START + HOUR,
			prefix: "smelp-scheduled-",
		});
		await copyBackupOffsite(second.file ?? "", { keep: 1, now: START + HOUR });
		expect(
			(await remote()).filter((name) => name.startsWith(first.file ?? "")),
		).toEqual([]);
	});

	test("a backup and attachments over 5 MB upload in parts and arrive whole", async () => {
		const name = "smelp-large.sqlite";
		const database = crypto.getRandomValues(new Uint8Array(6_000_000));
		const attachment = "1d6f1c1e-8f7a-4b8e-9a3c-6b2d5e4f3a21";
		mkdirSync(attachmentsOf(path.join(directory, name)), { recursive: true });
		writeFileSync(path.join(directory, name), database);
		writeFileSync(
			path.join(attachmentsOf(path.join(directory, name)), attachment),
			database,
		);

		expect((await copyBackupOffsite(name))?.ok).toBe(true);
		const copy = await bucket.file(storage.prefix + name).bytes();
		expect(Buffer.from(copy).equals(Buffer.from(database))).toBe(true);
		const tar = await bucket
			.file(`${storage.prefix}${name}.attachments.tar`)
			.bytes();
		// One header, the file padded to 512 bytes, and two empty blocks.
		expect(tar.length).toBe(
			512 + Math.ceil(database.length / 512) * 512 + 1024,
		);
	});

	test("backups taken by hand upload and are never pruned", async () => {
		// What the instance admin page's "Back up now" does.
		const result = await takeBackup({ now: START - HOUR });
		await copyBackupOffsite(result.file ?? "");
		const [byHand = ""] = await remoteBackups();
		expect(byHand).toMatch(/^smelp-\d{4}-.+\.sqlite$/);

		await changeBackupSchedule(
			{ frequency: "hourly", hour: 0, timeZone: "UTC", keep: 1 },
			START - 1,
		);
		await runDueBackup(START + 30_000);
		await runDueBackup(START + HOUR + 30_000);
		expect(await remoteBackups()).toEqual([
			byHand,
			scheduledName(START + HOUR + 30_000),
		]);
	});

	test("a failed upload is recorded without the secret, and prunes nothing", async () => {
		await saveOffsiteSettings({
			...storage,
			bucket: "no-such-bucket-for-smelp",
		});
		const result = await takeBackup({ now: START });
		const upload = await copyBackupOffsite(result.file ?? "", { keep: 1 });
		expect(upload?.ok).toBe(false);
		expect(upload?.error).toBeTruthy();
		const status = await offsiteStatus();
		expect(status.last?.ok).toBe(false);
		expect(JSON.stringify(status)).not.toContain(storage.secretAccessKey);
		expect(JSON.stringify(status)).not.toContain(storage.accessKeyId);
	});

	test("does nothing when no storage is set up", async () => {
		await saveOffsiteSettings(null);
		const result = await takeBackup({ now: START });
		expect(await copyBackupOffsite(result.file ?? "")).toBeNull();
		expect(await remote()).toEqual([]);
	});
});

describe("the backup storage setting", () => {
	test("an instance admin saves it, sees only whether secrets are set, and tests it", async () => {
		await saveOffsiteSettings(null);
		const admin = await signedInAdmin("offsite-settings-admin");
		const { accessKeyId, secretAccessKey, ...visible } = storage;

		await expect(
			admin.instance.updateOffsiteBackups({ ...visible }),
		).rejects.toThrow("access key");
		const saved = await admin.instance.updateOffsiteBackups({
			...visible,
			prefix: `/${storage.prefix}`,
			accessKeyId,
			secretAccessKey,
		});
		expect(saved.offsite).toMatchObject({
			source: "settings",
			bucket: storage.bucket,
			prefix: storage.prefix,
			accessKeyIdSet: true,
			secretAccessKeySet: true,
		});
		expect(JSON.stringify(saved)).not.toContain(secretAccessKey);
		expect(JSON.stringify(saved)).not.toContain(accessKeyId);

		// Blank credentials keep the saved ones.
		await admin.instance.updateOffsiteBackups({ ...visible, accessKeyId: "" });
		expect(await admin.instance.testOffsiteBackups()).toEqual({
			bucket: storage.bucket,
		});
		expect(await remote()).toEqual([]);

		await admin.instance.updateOffsiteBackups({
			...visible,
			bucket: "no-such-bucket-for-smelp",
		});
		await expect(admin.instance.testOffsiteBackups()).rejects.toThrow(
			"Couldn't reach the bucket",
		);

		await expect(
			admin.instance.updateOffsiteBackups({ ...visible, endpoint: "ftp://x" }),
		).rejects.toThrow();

		expect(
			(await admin.instance.updateOffsiteBackups(null)).offsite.source,
		).toBeNull();
	});

	test("variables on the server win, and can't be changed from the page", async () => {
		const admin = await signedInAdmin("offsite-env-admin");
		process.env.BACKUP_S3_BUCKET = "from-environment";
		process.env.BACKUP_S3_SECRET_ACCESS_KEY = "environment-secret";
		try {
			const { offsite } = await admin.instance.backups();
			expect(offsite).toMatchObject({
				source: "environment",
				bucket: "from-environment",
				secretAccessKeySet: true,
			});
			expect(JSON.stringify(offsite)).not.toContain("environment-secret");
			await expect(admin.instance.updateOffsiteBackups(null)).rejects.toThrow(
				"BACKUP_S3_",
			);
		} finally {
			delete process.env.BACKUP_S3_BUCKET;
			delete process.env.BACKUP_S3_SECRET_ACCESS_KEY;
		}
	});

	test("is for instance admins only", async () => {
		const client = createRouterClient(router, {
			context: {
				headers: new Headers(),
				ip: "192.0.2.210",
				resHeaders: new Headers(),
			},
		});
		await expect(client.instance.updateOffsiteBackups(null)).rejects.toThrow();
		await expect(client.instance.testOffsiteBackups()).rejects.toThrow();
	});
});
