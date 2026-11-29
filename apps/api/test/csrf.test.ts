import { beforeAll, describe, expect, test } from "bun:test";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { handler } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

let userId: string;
let cookie: string;

beforeAll(async () => {
	const { session, user } = await auth.signUp(
		"csrf@example.test",
		"Csrf",
		"csrf",
		"correct-horse-battery",
	);
	userId = user.id;
	cookie = `auth_session=${session.authSessionToken}`;
});

type Encoding = "query" | "form" | "json";

async function call(
	path: string,
	input: unknown,
	encoding: Encoding,
	headers: Record<string, string>,
) {
	const url = new URL(`http://localhost/rpc/${path}`);
	const data = JSON.stringify({ json: input });
	let init: RequestInit = { method: "POST", headers };
	if (encoding === "query") {
		url.searchParams.set("data", data);
		init = { method: "GET", headers };
	} else if (encoding === "form") {
		const form = new FormData();
		form.set("data", data);
		init.body = form;
	} else {
		init.headers = { ...headers, "content-type": "application/json" };
		init.body = data;
	}
	const request = new Request(url.href, init);
	const { response } = await handler.handle(request, {
		prefix: "/rpc",
		context: { headers: request.headers, ip: "198.18.9.1" },
	});
	if (!response) throw new Error(`No procedure matched ${path}`);
	return response;
}

const createToken = (encoding: Encoding, headers: Record<string, string>) =>
	call(
		"apiTokens/create",
		{ name: "Planted", expiresInDays: null },
		encoding,
		headers,
	);

const tokenCount = async () =>
	(
		(
			await sql`SELECT COUNT(*) AS n FROM api_token WHERE userId = ${userId}`
		)[0] as {
			n: number;
		}
	).n;

const webApp = () => ({ cookie, "x-csrf-token": "orpc" });

describe("requests to /rpc that a browser sends without the web app", () => {
	test("a cookie-authenticated GET link can't run a mutation", async () => {
		const before = await tokenCount();
		expect([403, 405]).toContain(
			(await createToken("query", { cookie })).status,
		);
		expect(await tokenCount()).toBe(before);
	});

	test("a cookie-authenticated form POST can't run a mutation", async () => {
		const before = await tokenCount();
		expect((await createToken("form", { cookie })).status).toBe(403);
		expect(await tokenCount()).toBe(before);
	});

	test("a sign-in form POST is refused", async () => {
		const response = await call(
			"auth/signIn",
			{ email: "csrf@example.test", password: "correct-horse-battery" },
			"form",
			{},
		);
		expect(response.status).toBe(403);
	});
});

describe("requests the real clients send", () => {
	test("the web app's own call works", async () => {
		const before = await tokenCount();
		expect((await createToken("json", webApp())).status).toBe(200);
		expect(await tokenCount()).toBe(before + 1);
	});

	test("a Bearer-token call works without the header", async () => {
		const created = await createToken("json", webApp());
		const { json } = (await created.json()) as { json: { token: string } };
		const response = await call(
			"workspace/create",
			{ name: "Via token" },
			"json",
			{
				authorization: `Bearer ${json.token}`,
			},
		);
		expect(response.status).toBe(200);
	});
});
