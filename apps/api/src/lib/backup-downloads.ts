import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ORPCError } from "@orpc/server";
import { databasePath } from "@smelp/db";
import { requireInstanceAdmin } from "./access";
import { attachmentsOf, backupsDirectory, STORAGE_KEY } from "./backup";

// Only names smelp itself gives backups, so a request can never reach another file.
// The length leaves the folder name room in a tar header's 155-byte prefix.
const BACKUP_NAME = /^[\w-][\w.-]{0,119}\.sqlite$/;

export type BackupFile = {
	name: string;
	bytes: number;
	at: number;
	/** Files in the backup's attachments folder, 0 if it has none. */
	attachments: number;
};

export function attachmentFiles(folder: string) {
	try {
		return readdirSync(folder, { withFileTypes: true })
			.filter((entry) => entry.isFile() && STORAGE_KEY.test(entry.name))
			.map((entry) => entry.name);
	} catch {
		return [];
	}
}

/** Every finished backup in the backups folder, newest first. */
export function listBackups(): BackupFile[] {
	const directory = backupsDirectory(databasePath());
	let names: string[];
	try {
		names = readdirSync(directory);
	} catch {
		return [];
	}
	return names
		.filter((name) => BACKUP_NAME.test(name))
		.flatMap((name) => {
			const file = path.join(directory, name);
			const stats = statSync(file, { throwIfNoEntry: false });
			if (!stats?.isFile()) return [];
			return [
				{
					name,
					bytes: stats.size,
					at: stats.mtimeMs,
					attachments: attachmentFiles(attachmentsOf(file)).length,
				},
			];
		})
		.sort((a, b) => b.at - a.at);
}

const fail = (status: number, message: string) =>
	new Response(message, { status });

const DOWNLOAD_HEADERS = {
	"X-Content-Type-Options": "nosniff",
	"Content-Security-Policy": "default-src 'none'; sandbox",
	// Backups hold password hashes, so no cache along the way may keep one.
	"Cache-Control": "no-store",
};

async function backupFor(request: Request, name: string) {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return fail(405, "Method not allowed");
	}
	try {
		await requireInstanceAdmin(request.headers);
	} catch (error) {
		if (error instanceof ORPCError) return fail(error.status, error.message);
		throw error;
	}
	if (!BACKUP_NAME.test(name)) return fail(404, "Not found");
	const file = path.join(backupsDirectory(databasePath()), name);
	if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
		return fail(404, "Not found");
	}
	return file;
}

/** The backup's database file, for instance admins only. */
export async function backupDownloadResponse(request: Request, name: string) {
	const file = await backupFor(request, name);
	if (file instanceof Response) return file;
	return new Response(Bun.file(file), {
		headers: {
			...DOWNLOAD_HEADERS,
			"Content-Type": "application/vnd.sqlite3",
			"Content-Disposition": `attachment; filename="${name}"`,
		},
	});
}

const BLOCK = 512;

function octal(value: number, width: number) {
	return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

// A ustar header with the folder in the prefix field, so long backup names still fit.
function tarHeader(folder: string, name: string, size: number, mtime: number) {
	const header = new Uint8Array(BLOCK);
	const put = (offset: number, text: string) =>
		header.set(new TextEncoder().encode(text), offset);
	put(0, name);
	put(100, octal(0o600, 8));
	put(108, octal(0, 8));
	put(116, octal(0, 8));
	put(124, octal(size, 12));
	put(136, octal(Math.floor(mtime / 1000), 12));
	put(148, "        ");
	put(156, "0");
	put(257, "ustar\u000000");
	put(345, folder);
	const sum = header.reduce((total, byte) => total + byte, 0);
	put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
	return header;
}

export async function* tarEntries(
	folder: string,
	source: string,
	keys: string[],
) {
	for (const key of keys) {
		const file = path.join(source, key);
		const stats = statSync(file, { throwIfNoEntry: false });
		// Removed since the list was read: the backup no longer has it.
		if (!stats?.isFile()) continue;
		yield tarHeader(folder, key, stats.size, stats.mtimeMs);
		// Attachment files never change, but a tar entry must match its header.
		const reader = Bun.file(file).stream().getReader();
		let written = 0;
		try {
			while (written < stats.size) {
				const { done, value } = await reader.read();
				if (done) break;
				const part = value.subarray(0, stats.size - written);
				written += part.length;
				yield part;
			}
		} finally {
			await reader.cancel();
		}
		if (written < stats.size) yield new Uint8Array(stats.size - written);
		const padding = (BLOCK - (stats.size % BLOCK)) % BLOCK;
		if (padding > 0) yield new Uint8Array(padding);
	}
	yield new Uint8Array(BLOCK * 2);
}

/**
 * The backup's attachments as a tar, streamed. Unpacked beside the database file it
 * recreates the folder `bun run restore` looks for.
 */
export async function backupAttachmentsResponse(
	request: Request,
	name: string,
) {
	const file = await backupFor(request, name);
	if (file instanceof Response) return file;
	const source = attachmentsOf(file);
	const keys = attachmentFiles(source);
	if (keys.length === 0) return fail(404, "This backup has no attachments");
	const entries = tarEntries(path.basename(source), source, keys);
	return new Response(
		new ReadableStream<Uint8Array>({
			async pull(controller) {
				const next = await entries.next();
				if (next.done) controller.close();
				else controller.enqueue(next.value);
			},
			async cancel() {
				await entries.return(undefined);
			},
		}),
		{
			headers: {
				...DOWNLOAD_HEADERS,
				"Content-Type": "application/x-tar",
				"Content-Disposition": `attachment; filename="${name}.attachments.tar"`,
			},
		},
	);
}
