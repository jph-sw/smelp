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
import { startScheduledRules } from "./lib/automation/schedule";
import { avatarResponse } from "./lib/avatars";
import { markServerRunning } from "./lib/backup";
import {
	backupAttachmentsResponse,
	backupDownloadResponse,
} from "./lib/backup-downloads";
import { calendarFeedResponse } from "./lib/calendar-feed";
import { clientIp as clientIpFrom } from "./lib/client-ip";
import { startDueReminders } from "./lib/due-reminders";
import { startEmailDigests } from "./lib/email-digest";
import { projectExportResponse } from "./lib/export";
import {
	giteaWebhookResponse,
	githubWebhookResponse,
	gitlabWebhookResponse,
} from "./lib/github-webhook";
import { statusResponse } from "./lib/health";
import { liveResponse } from "./lib/live";
import { logMailStatus } from "./lib/mail";
import { mcpResponse } from "./lib/mcp";
import { oauthRoutes } from "./lib/oauth";
import { logOidcStatus } from "./lib/oidc";
import { projectBackgroundResponse } from "./lib/project-backgrounds";
import { projectFullExportResponse } from "./lib/project-export";
import { startScheduledBackups } from "./lib/scheduled-backups";
import {
	setSecurityHeaders,
	withSecurityHeaders,
} from "./lib/security-headers";
import { startTrashPurge } from "./lib/trash";
import { version } from "./lib/version";
import { createWebAppHandler } from "./lib/web-app";
import { startWebhookDelivery } from "./lib/webhooks";
import { handler } from "./router";
import { oidcCallback, oidcStart } from "./routes/auth/oidc";

const migrator = new Migrator();
const utils = new Utils();

await migrator.up();
logMailStatus();
logOidcStatus();
startWebhookDelivery();
startEmailDigests();
startDueReminders();
startScheduledRules();
startTrashPurge();
startScheduledBackups();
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

export type {
	GadgetConfig,
	GadgetData,
	GadgetResult,
	GadgetTypeName,
} from "./lib/gadgets";
export type {
	GroupField,
	GroupValue,
	IssueCounts,
} from "./lib/issue-aggregate";
export type { LiveEvent } from "./lib/live";
export type { AppRouter } from "./router";
export type {
	Dashboard,
	DashboardGadget,
	DashboardHome,
	DashboardWithGadgets,
} from "./routes/dashboard";
export type { Blocker, SubItemProgress } from "./routes/issues";

const clientIp = (request: Request): string =>
	clientIpFrom(request, server.requestIP(request)?.address);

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

// Every response gets nosniff and HSTS, and no-store unless it chose its own caching.
function secureRoutes<R extends string>(
	routes: {
		[P in R]: (request: Bun.BunRequest<P>) => Response | Promise<Response>;
	},
) {
	const secured = { ...routes };
	for (const path in secured) {
		secured[path] = withSecurityHeaders(routes[path]);
	}
	return secured;
}

const notFound = () => new Response("Not found", { status: 404 });

const server = Bun.serve({
	// Bigger bodies are refused by Bun itself. Its 128 MB default is raised when the
	// file limit is set higher.
	maxRequestBodySize: Math.max(maxRequestBytes(), 128 * 1024 * 1024),
	fetch: withSecurityHeaders(webApp ?? notFound),
	// For failures outside the API's own handling, like avatars and static files.
	error(error) {
		utils.logger.error("Request failed", error);
		const response = new Response("Something went wrong", { status: 500 });
		setSecurityHeaders(response.headers);
		return response;
	},
	routes: secureRoutes({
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
		// A stream stays open for as long as the tab does, so Bun's idle timeout is off for it.
		"/api/live": (request) => {
			server.timeout(request, 0);
			return liveResponse(request);
		},
		"/api/auth/oidc/start": (request) => oidcStart(request, clientIp(request)),
		"/api/auth/oidc/callback": (request) =>
			oidcCallback(request, clientIp(request)),
		"/api/auth/oidc/:provider/start": (request) =>
			oidcStart(request, clientIp(request), request.params.provider),
		"/api/auth/oidc/:provider/callback": (request) =>
			oidcCallback(request, clientIp(request), request.params.provider),
		"/api/attachments": (request) =>
			uploadAttachment(request, clientIp(request)),
		"/api/attachments/:id": (request) =>
			attachmentResponse(request.headers, request.params.id, request.method),
		"/api/avatars/:userId": (request) =>
			avatarResponse(request.headers, request.params.userId),
		"/api/github/webhook/:connectionId": (request) =>
			githubWebhookResponse(request, request.params.connectionId),
		"/api/gitea/webhook/:connectionId": (request) =>
			giteaWebhookResponse(request, request.params.connectionId),
		"/api/gitlab/webhook/:connectionId": (request) =>
			gitlabWebhookResponse(request, request.params.connectionId),
		"/api/projects/:projectId/export/:format": (request) =>
			projectExportResponse(
				request,
				request.params.projectId,
				request.params.format,
			),
		"/api/projects/:projectId/full-export": (request) =>
			projectFullExportResponse(request, request.params.projectId),
		"/api/instance/backups/:name": (request) =>
			backupDownloadResponse(request, request.params.name),
		"/api/instance/backups/:name/attachments": (request) =>
			backupAttachmentsResponse(request, request.params.name),
		"/api/project-backgrounds/:projectId": (request) =>
			projectBackgroundResponse(request.headers, request.params.projectId),
		"/ics/:file": (request) =>
			calendarFeedResponse(request, request.params.file),
	}),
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
