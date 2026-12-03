#!/usr/bin/env bun
import { ORPCError } from "@orpc/client";
import { createApi } from "./api";
import { CliError, run } from "./commands";
import { loadConfig, removeConfig, saveConfig } from "./config";
import { browserLogin } from "./oauth";

const env = process.env;

// Typed at a terminal the token isn't echoed. Piped in, it's read whole.
async function readToken() {
	if (!process.stdin.isTTY) return await Bun.stdin.text();
	process.stdout.write("API token (from your account page): ");
	process.stdin.setRawMode(true);
	process.stdin.resume();
	process.stdin.setEncoding("utf8");
	let token = "";
	try {
		for await (const chunk of process.stdin) {
			for (const char of chunk as string) {
				if (char === "\u0003") process.exit(130);
				if (char === "\r" || char === "\n") return token;
				token = char === "\u007f" ? token.slice(0, -1) : token + char;
			}
		}
		return token;
	} finally {
		process.stdin.setRawMode(false);
		process.stdin.pause();
		process.stdout.write("\n");
	}
}

function git(args: string[]) {
	const result = Bun.spawnSync(["git", ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		ok: result.exitCode === 0,
		output: `${result.stdout.toString()}${result.stderr.toString()}`,
	};
}

function openUrl(url: string) {
	const command =
		process.platform === "darwin"
			? ["open", url]
			: process.platform === "win32"
				? ["cmd", "/c", "start", "", url]
				: ["xdg-open", url];
	try {
		Bun.spawn(command, { stdout: "ignore", stderr: "ignore" }).unref();
	} catch {
		// No opener installed: the URL is printed anyway.
	}
}

function messageOf(error: unknown) {
	if (error instanceof CliError) return error.message;
	if (error instanceof ORPCError) {
		if (error.code === "UNAUTHORIZED") {
			return "smelp refused the login. Run `smelp login` again.";
		}
		if (error.code === "NOT_FOUND") return "Not found, or you can't see it.";
		if (error.code === "FORBIDDEN") return "You aren't allowed to do that.";
		const issues: { message: string }[] = error.data?.issues ?? [];
		return [error.message, ...issues.map((issue) => issue.message)].join(": ");
	}
	if (error instanceof TypeError && /fetch|connect/i.test(error.message)) {
		return `Couldn't reach smelp: ${error.message}`;
	}
	return error instanceof Error ? error.message : String(error);
}

try {
	await run(process.argv.slice(2), {
		config: await loadConfig(env),
		api: (config) =>
			createApi(config, { onRefresh: (renewed) => saveConfig(env, renewed) }),
		saveConfig: (config) => saveConfig(env, config),
		removeConfig: () => removeConfig(env),
		readToken,
		interactive: process.stdin.isTTY === true,
		browserLogin: (url) =>
			browserLogin(url, { openUrl, out: (text) => console.log(text) }),
		git,
		openUrl,
		out: (text) => console.log(text),
	});
} catch (error) {
	console.error(messageOf(error));
	process.exit(1);
}
