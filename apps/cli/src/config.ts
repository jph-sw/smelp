import { chmod, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

// A browser login also keeps what renews its hour-long token.
export type Config = {
	url: string;
	token: string;
	refreshToken?: string;
	clientId?: string;
};

export function configPath(env: Record<string, string | undefined>) {
	const base = env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
	return path.join(base, "smelp", "config.json");
}

export function normalizeUrl(url: string) {
	const trimmed = url.trim().replace(/\/+$/, "");
	if (!/^https?:\/\//.test(trimmed)) {
		throw new Error(
			`"${url}" isn't a URL. Use one like https://smelp.example.com`,
		);
	}
	return trimmed;
}

async function readFile(file: string): Promise<Partial<Config>> {
	const handle = Bun.file(file);
	if (!(await handle.exists())) return {};
	return (await handle.json()) as Partial<Config>;
}

// SMELP_URL and SMELP_TOKEN win over the saved file, so CI and agents need no login.
export async function loadConfig(
	env: Record<string, string | undefined>,
): Promise<Partial<Config>> {
	const saved = await readFile(configPath(env));
	const url = env.SMELP_URL ? normalizeUrl(env.SMELP_URL) : saved.url;
	// A saved refresh token renews only the saved login, on the saved address.
	if (env.SMELP_TOKEN || url !== saved.url) {
		return { url, token: env.SMELP_TOKEN || saved.token };
	}
	return saved;
}

// The file holds a secret, so only its owner may read it.
export async function saveConfig(
	env: Record<string, string | undefined>,
	config: Config,
) {
	const file = configPath(env);
	await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	await Bun.write(file, `${JSON.stringify(config, null, "\t")}\n`, {
		mode: 0o600,
	});
	await chmod(file, 0o600);
	return file;
}

export async function removeConfig(env: Record<string, string | undefined>) {
	await rm(configPath(env), { force: true });
}
