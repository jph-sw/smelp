import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { handler, router } = await import("../src/router");
const { UPLOAD_HEADER, uploadAttachment } = await import(
	"../src/lib/attachments"
);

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

describe("uploads to /api/attachments", () => {
	let issueId: string;

	beforeAll(async () => {
		const client = createRouterClient(router, {
			context: { headers: new Headers({ cookie }), ip: "198.18.9.1" },
		});
		await client.workspace.create({ name: "Csrf uploads" });
		await client.project.create({
			id: "CSUP",
			name: "Csrf uploads",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: "csrf_uploads",
		});
		const [state] = await client.states.find({ projectId: "CSUP" });
		if (!state) throw new Error("The project has no states");
		issueId = (
			await client.issue.create({
				title: "Target",
				description: "",
				state: state.id,
				workspaceId: "csrf_uploads",
				projectId: "CSUP",
			})
		).id;
	});

	// A multipart body built by hand, so the request carries its size the way a
	// browser's does.
	async function upload(headers: Record<string, string>) {
		const boundary = "----smelp-csrf-boundary";
		const body = await new Blob([
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="planted.txt"\r\nContent-Type: text/plain\r\n\r\nplanted\r\n--${boundary}--\r\n`,
		]).arrayBuffer();
		return uploadAttachment(
			new Request(`http://localhost/api/attachments?issueId=${issueId}`, {
				method: "POST",
				headers: {
					...headers,
					"content-type": `multipart/form-data; boundary=${boundary}`,
					"content-length": String(body.byteLength),
				},
				body,
			}),
			"198.51.100.31",
		);
	}

	const attachmentCount = async () =>
		(
			(
				await sql`SELECT COUNT(*) AS n FROM attachment WHERE issueId = ${issueId}`
			)[0] as { n: number }
		).n;

	test("a form on a sibling subdomain can't upload with the session cookie", async () => {
		const before = await attachmentCount();
		// What a browser sends for a plain HTML form there: the SameSite=Lax cookie
		// goes along, but no custom header can be added without a preflight.
		const response = await upload({
			cookie,
			origin: "https://evil.smelp.example.test",
			"sec-fetch-site": "same-site",
			"sec-fetch-mode": "navigate",
		});
		expect(response.status).toBe(403);
		expect(await attachmentCount()).toBe(before);
	});

	test("a cookie-only form POST is refused without fetch metadata too", async () => {
		const before = await attachmentCount();
		expect((await upload({ cookie })).status).toBe(403);
		expect(await attachmentCount()).toBe(before);
	});

	test("a script on a sibling subdomain is refused even with the header", async () => {
		const before = await attachmentCount();
		const response = await upload({
			cookie,
			[UPLOAD_HEADER]: "1",
			"sec-fetch-site": "same-site",
		});
		expect(response.status).toBe(403);
		expect(await attachmentCount()).toBe(before);
	});

	test("the web app's own upload works", async () => {
		const before = await attachmentCount();
		const response = await upload({
			cookie,
			[UPLOAD_HEADER]: "1",
			"sec-fetch-site": "same-origin",
		});
		expect(response.status).toBe(201);
		expect(await attachmentCount()).toBe(before + 1);
	});

	test("a Bearer-token upload works", async () => {
		const created = await createToken("json", webApp());
		const { json } = (await created.json()) as { json: { token: string } };
		const before = await attachmentCount();
		const response = await upload({
			authorization: `Bearer ${json.token}`,
			[UPLOAD_HEADER]: "1",
		});
		expect(response.status).toBe(201);
		expect(await attachmentCount()).toBe(before + 1);
	});
});
