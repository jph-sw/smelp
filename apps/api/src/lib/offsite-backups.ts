import path from "node:path";
import { DB, databasePath, Utils } from "@smelp/db";
import { S3Client } from "bun";
import { attachmentsOf, backupsDirectory, SCHEDULED_FILE } from "./backup";
import { attachmentFiles, tarEntries } from "./backup-downloads";

// Copies of each backup in S3-compatible storage (AWS, MinIO, Backblaze B2, R2...).
// Set by an instance admin on /ceo, or by these variables, which win when
// BACKUP_S3_BUCKET is set:
//
//   BACKUP_S3_BUCKET             the bucket to copy backups into
//   BACKUP_S3_ENDPOINT           the service's address, AWS when unset
//   BACKUP_S3_REGION             the bucket's region, if the service needs one
//   BACKUP_S3_PREFIX             a folder in the bucket, like "smelp/"
//   BACKUP_S3_ACCESS_KEY_ID      the access key
//   BACKUP_S3_SECRET_ACCESS_KEY  its secret

const sql = new DB().sqlite;
const utils = new Utils();

export type OffsiteSettings = {
	endpoint: string;
	bucket: string;
	region: string;
	prefix: string;
	accessKeyId: string;
	secretAccessKey: string;
};

export type LastUpload = {
	at: number;
	ok: boolean;
	file?: string;
	error?: string;
};

export type OffsiteStatus = {
	source: "environment" | "settings" | null;
	endpoint: string;
	bucket: string;
	region: string;
	prefix: string;
	accessKeyIdSet: boolean;
	secretAccessKeySet: boolean;
	uploading: boolean;
	last: LastUpload | null;
};

type Key = "backupOffsite" | "backupOffsiteLast";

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

/** "" or a folder name ending in one slash, so keys are always prefix + name. */
export function normalizePrefix(prefix: string) {
	const trimmed = prefix.trim().replace(/^\/+|\/+$/g, "");
	return trimmed ? `${trimmed}/` : "";
}

function fromEnvironment(): OffsiteSettings | null {
	const env = process.env;
	if (!env.BACKUP_S3_BUCKET?.trim()) return null;
	return {
		endpoint: env.BACKUP_S3_ENDPOINT?.trim() ?? "",
		bucket: env.BACKUP_S3_BUCKET.trim(),
		region: env.BACKUP_S3_REGION?.trim() ?? "",
		prefix: normalizePrefix(env.BACKUP_S3_PREFIX ?? ""),
		accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID ?? "",
		secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY ?? "",
	};
}

export const isOffsiteSetByEnvironment = () => fromEnvironment() !== null;

export const savedOffsiteSettings = () =>
	read<OffsiteSettings>("backupOffsite");

async function offsiteSettings() {
	return fromEnvironment() ?? (await savedOffsiteSettings()) ?? null;
}

export async function saveOffsiteSettings(settings: OffsiteSettings | null) {
	if (settings) {
		await write("backupOffsite", {
			...settings,
			prefix: normalizePrefix(settings.prefix),
		});
	} else {
		await sql`DELETE FROM instance_setting WHERE key = 'backupOffsite'`;
	}
}

// Blank credentials from the environment let Bun fall back to its own
// S3_*/AWS_* variables.
const clientFor = (settings: OffsiteSettings) =>
	new S3Client({
		bucket: settings.bucket,
		endpoint: settings.endpoint || undefined,
		region: settings.region || undefined,
		accessKeyId: settings.accessKeyId || undefined,
		secretAccessKey: settings.secretAccessKey || undefined,
	});

// The service's own words, with the code that names the problem. The secret is
// never in a request, but is masked in case a service echoes something back.
function describe(error: unknown, settings: OffsiteSettings) {
	const code =
		error && typeof error === "object" && "code" in error
			? String(error.code)
			: "";
	const message = error instanceof Error ? error.message : String(error);
	const text =
		code && !message.includes(code) ? `${message} (${code})` : message;
	return settings.secretAccessKey
		? text.replaceAll(settings.secretAccessKey, "***")
		: text;
}

let uploading = 0;

export async function offsiteStatus(): Promise<OffsiteStatus> {
	const environment = fromEnvironment();
	const settings = environment ?? (await savedOffsiteSettings());
	return {
		source: environment ? "environment" : settings ? "settings" : null,
		endpoint: settings?.endpoint ?? "",
		bucket: settings?.bucket ?? "",
		region: settings?.region ?? "",
		prefix: settings?.prefix ?? "",
		accessKeyIdSet: Boolean(settings?.accessKeyId),
		secretAccessKeySet: Boolean(settings?.secretAccessKey),
		uploading: uploading > 0,
		last: (await read<LastUpload>("backupOffsiteLast")) ?? null,
	};
}

async function listNames(client: S3Client, prefix: string, under: string) {
	const names: string[] = [];
	let continuationToken: string | undefined;
	do {
		const page = await client.list({
			prefix: prefix + under,
			continuationToken,
		});
		for (const object of page.contents ?? []) {
			const name = object.key.slice(prefix.length);
			if (!name.includes("/")) names.push(name);
		}
		continuationToken = page.isTruncated
			? page.nextContinuationToken
			: undefined;
	} while (continuationToken);
	return names;
}

const TAR_SUFFIX = ".attachments.tar";

/**
 * Removes the oldest scheduled copies beyond keep, the same rule as the local
 * folder, and attachment tars left by an upload that never finished.
 */
async function pruneOffsite(client: S3Client, prefix: string, keep: number) {
	const names = await listNames(client, prefix, "smelp-scheduled-");
	const kept = new Set(
		names
			.filter((name) => SCHEDULED_FILE.test(name))
			.sort()
			.reverse()
			.slice(0, keep),
	);
	const old = names.filter((name) => {
		const backup = name.endsWith(TAR_SUFFIX)
			? name.slice(0, -TAR_SUFFIX.length)
			: name;
		return SCHEDULED_FILE.test(backup) && !kept.has(backup);
	});
	for (const name of old) await client.delete(prefix + name);
	return old.filter((name) => SCHEDULED_FILE.test(name));
}

/**
 * Uploads a backup from the backups folder, with its attachments as the same
 * tar the admin page downloads, then prunes scheduled copies when keep is given.
 * Does nothing when no storage is set up. Failures are logged and recorded, not
 * thrown.
 */
export async function copyBackupOffsite(
	name: string,
	options: { keep?: number; now?: number } = {},
): Promise<LastUpload | null> {
	const settings = await offsiteSettings();
	if (!settings) return null;
	const at = options.now ?? Date.now();
	const client = clientFor(settings);
	const file = path.join(backupsDirectory(databasePath()), name);
	let result: LastUpload;
	uploading += 1;
	try {
		// The database goes last, so a copy without its tar is never mistaken for
		// a finished one.
		const folder = attachmentsOf(file);
		const keys = attachmentFiles(folder);
		if (keys.length > 0) {
			const writer = client.file(settings.prefix + name + TAR_SUFFIX).writer({
				type: "application/x-tar",
			});
			for await (const chunk of tarEntries(
				path.basename(folder),
				folder,
				keys,
			)) {
				await writer.write(chunk);
			}
			await writer.end();
		}
		await client.write(settings.prefix + name, Bun.file(file));
		if (options.keep !== undefined) {
			await pruneOffsite(client, settings.prefix, options.keep);
		}
		result = { at, ok: true, file: name };
	} catch (error) {
		const message = describe(error, settings);
		utils.logger.error(
			`Copying ${name} to ${settings.bucket} failed: ${message}`,
		);
		result = { at, ok: false, file: name, error: message };
	} finally {
		uploading -= 1;
	}
	await write("backupOffsiteLast", result);
	return result;
}

/** Writes, lists and deletes a small file, which is everything a backup needs. */
export async function testOffsiteConnection() {
	const settings = await offsiteSettings();
	if (!settings) throw new Error("No backup storage is set up.");
	const client = clientFor(settings);
	const key = `${settings.prefix}.smelp-connection-test`;
	try {
		await client.write(key, "smelp can write backups here.\n");
		await client.list({ prefix: settings.prefix, maxKeys: 1 });
		await client.delete(key);
	} catch (error) {
		throw new Error(describe(error, settings));
	}
	return { bucket: settings.bucket };
}
