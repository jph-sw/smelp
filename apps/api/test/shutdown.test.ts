import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "smelp-shutdown-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const repoRoot = path.resolve(import.meta.dir, "../../..");

async function startServer(directory: string) {
	mkdirSync(directory, { recursive: true });
	const dbPath = path.join(directory, "smelp.sqlite");
	const server = Bun.spawn(["bun", "apps/api/src/index.ts"], {
		cwd: repoRoot,
		env: {
			...process.env,
			PORT: "0",
			DATABASE_PATH: dbPath,
			ATTACHMENTS_PATH: path.join(directory, "attachments"),
			CORS_ORIGINS: "https://app.example.test",
		},
		stdout: "pipe",
		stderr: "pipe",
	});

	const reader = server.stdout.getReader();
	const decoder = new TextDecoder();
	let output = "";
	let url: string | undefined;

	try {
		while (!url) {
			const chunk = await Promise.race([
				reader.read(),
				Bun.sleep(10_000).then(() => {
					throw new Error(`Server didn't start in time:\n${output}`);
				}),
			]);
			if (chunk.done) {
				const errText = await new Response(server.stderr).text();
				throw new Error(
					`Server exited before listening:\n${output}\n${errText}`,
				);
			}
			output += decoder.decode(chunk.value, { stream: true });
			const match = output.match(/running at (https?:\/\/\S+)/);
			if (match?.[1]) {
				url = match[1].replace(/\/$/, "");
			}
		}
	} catch (error) {
		server.kill("SIGKILL");
		await server.exited;
		throw error;
	} finally {
		reader.releaseLock();
	}

	return { server, dbPath, url };
}

describe("graceful shutdown", () => {
	test("keeps the running marker until requests drain, then closes SQLite and clears the marker", async () => {
		const directory = path.join(root, "drain");
		const { server, dbPath, url } = await startServer(directory);
		let locker: Database | undefined;

		try {
			expect(existsSync(`${dbPath}.running`)).toBe(true);

			// Hold the SQLite write lock so the sign-up request stays in flight.
			locker = new Database(dbPath);
			locker.run("PRAGMA busy_timeout = 10000");
			locker.run("BEGIN IMMEDIATE");

			const pendingSignUp = fetch(`${url}/rpc/auth/signUp`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-csrf-token": "orpc",
				},
				body: JSON.stringify({
					json: {
						email: "shutdown@example.test",
						password: "correct-horse-battery",
						fullName: "Shutdown Test",
						displayName: "shutdowntest",
					},
				}),
			});

			// Give the server a moment to accept the request and block on SQLite.
			await Bun.sleep(100);
			server.kill("SIGTERM");
			await Bun.sleep(150);

			// Still draining: the process and its running marker stay up until requests finish.
			expect(server.exitCode).toBeNull();
			expect(existsSync(`${dbPath}.running`)).toBe(true);

			locker.run("COMMIT");
			locker.close();
			locker = undefined;

			const response = await pendingSignUp;
			expect(response.status).toBe(200);

			const exitCode = await server.exited;
			expect(exitCode).toBe(0);
			expect(existsSync(`${dbPath}.running`)).toBe(false);
			expect(existsSync(`${dbPath}-wal`)).toBe(false);
			expect(existsSync(`${dbPath}-shm`)).toBe(false);

			const verify = new Database(dbPath, { readonly: true });
			try {
				const user = verify
					.query("SELECT email FROM auth_user WHERE email = ?")
					.get("shutdown@example.test") as { email: string } | null;
				expect(user?.email).toBe("shutdown@example.test");
			} finally {
				verify.close();
			}
		} finally {
			locker?.close();
			if (server.exitCode === null) {
				server.kill("SIGKILL");
				await server.exited;
			}
		}
	});
});
