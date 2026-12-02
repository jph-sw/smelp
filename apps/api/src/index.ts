import path from "node:path";
import type { Context } from "@orpc/server";
import type { RPCHandler } from "@orpc/server/fetch";
import type { FriendlyStandardHandleOptions } from "@orpc/server/standard";
import { DB, databasePath, Utils } from "@smelp/db";
import { Migrator } from "@smelp/migrate";

import {
	attachmentResponse,
	maxRequestBytes,
	sweepAttachments,
	uploadAttachment,
} from "./lib/attachments";
import { avatarResponse } from "./lib/avatars";
import { markServerRunning } from "./lib/backup";
import { githubWebhookResponse } from "./lib/github-webhook";
import { statusResponse } from "./lib/health";
import { logMailStatus } from "./lib/mail";
import { mcpResponse } from "./lib/mcp";
import { oauthRoutes } from "./lib/oauth";
import { logOidcStatus } from "./lib/oidc";
import { projectBackgroundResponse } from "./lib/project-backgrounds";
import { version } from "./lib/version";
import { createWebAppHandler } from "./lib/web-app";
import { handler } from "./router";
import { oidcCallback, oidcStart } from "./routes/auth/oidc";

const migrator = new Migrator();
const utils = new Utils();

await migrator.up();
logMailStatus();
logOidcStatus();
sweepAttachments()
	.then((removed) => {
		if (removed > 0) {
			utils.logger.info(`Removed ${removed} unused attachment file(s)`);
		}
	})
	.catch((error) => utils.logger.warn("Attachment cleanup failed", error));

function bunRequestHandler<T extends Context>(
	handler: RPCHandler<T>,
	options: (request: Request) => FriendlyStandardHandleOptions<T>,
): (request: Request) => Promise<Response> {
	return async (request: Request) => {
		const { matched, response } = await handler.handle(
			request,
			options(request),
		);

		if (matched) {
			return response;
		}

		return new Response("Not found", { status: 404 });
	};
}

export type { AppRouter } from "./router";

// Only trust X-Forwarded-For behind a proxy that sets it; otherwise anyone can
// spoof it. A trusted proxy appends the address it saw, so the last entry is real.
function clientIp(request: Request): string {
	if (process.env.TRUST_PROXY === "true") {
		const forwarded = request.headers.get("x-forwarded-for")?.split(",").at(-1);
		if (forwarded) return forwarded.trim();
	}
	return server.requestIP(request)?.address ?? "unknown";
}

const rpcRouteHandler = bunRequestHandler(handler, (request) => ({
	prefix: "/rpc",
	context: {
		headers: request.headers,
		ip: clientIp(request),
	},
}));

// In development the web app comes from Vite instead, on its own port.
const webApp = await createWebAppHandler(
	process.env.WEB_DIST ?? path.resolve(import.meta.dir, "../../web/dist"),
);
if (!webApp && process.env.NODE_ENV === "production") {
	utils.logger.warn("The web app isn't built, so only the API is being served");
}

const server = Bun.serve({
	// Bigger bodies are refused by Bun itself. Its 128 MB default is raised when the
	// file limit is set higher.
	maxRequestBodySize: Math.max(maxRequestBytes(), 128 * 1024 * 1024),
	fetch: webApp ?? (() => new Response("Not found", { status: 404 })),
	// For failures outside the API's own handling, like avatars and static files.
	error(error) {
		utils.logger.error("Request failed", error);
		return new Response("Something went wrong", { status: 500 });
	},
	routes: {
		"/rpc": rpcRouteHandler,
		"/rpc/*": rpcRouteHandler,
		"/mcp": (request) => mcpResponse(request, clientIp(request)),
		...Object.fromEntries(
			Object.entries(oauthRoutes).map(([path, respond]) => [
				path,
				(request: Request) => respond(request, clientIp(request)),
			]),
		),
		"/api/status": () => statusResponse(),
		"/api/auth/oidc/start": (request) => oidcStart(request, clientIp(request)),
		"/api/auth/oidc/callback": (request) =>
			oidcCallback(request, clientIp(request)),
		"/api/attachments": (request) => uploadAttachment(request),
		"/api/attachments/:id": (request) =>
			attachmentResponse(request.headers, request.params.id, request.method),
		"/api/avatars/:userId": (request) =>
			avatarResponse(request.headers, request.params.userId),
		"/api/github/webhook/:connectionId": (request) =>
			githubWebhookResponse(request, request.params.connectionId),
		"/api/project-backgrounds/:projectId": (request) =>
			projectBackgroundResponse(request.headers, request.params.projectId),
	},
});

utils.logger.info(`𖹭 smelp ${version} running at ${server.url}`);

const clearRunningMarker = markServerRunning(databasePath());

let shuttingDown = false;
async function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;
	let exitCode = 0;
	try {
		await server.stop();
	} catch (error) {
		utils.logger.error("Server stop failed", error);
		exitCode = 1;
	}
	try {
		await DB.close();
	} catch (error) {
		utils.logger.error("Database close failed", error);
		exitCode = 1;
	}
	clearRunningMarker();
	process.exit(exitCode);
}

// Finishes requests in progress. As the first process in a container, nothing else
// would handle these, and Docker would wait and then force it to stop.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
	process.on(signal, shutdown);
}
