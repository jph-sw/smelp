import { ORPCError } from "@orpc/server";
import { roleHasPermission } from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import {
	type Access,
	requireWorkspacePermission,
	resolveViewer,
	type Viewer,
} from "../lib/access";
import { Day } from "../lib/day";
import {
	GADGET_TYPE_NAMES,
	type GadgetConfig,
	type GadgetResult,
	type GadgetTypeName,
	gadgetTypes,
	isGadgetTypeName,
} from "../lib/gadgets";
import { base } from "../orpc";

const sql = new DB().sqlite;

const NonEmpty = v.pipe(v.string(), v.minLength(1));
const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60));
const Title = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80));
const Width = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4));
const Height = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4));
const MAX_GADGETS = 30;
const MAX_CONFIG_LENGTH = 10_000;

export type Dashboard = tables["dashboard"] & {
	/** Whether the viewer may rename, rearrange or delete it: its owner, or a
	 *  workspace admin once it's shared. */
	canEdit: boolean;
};

type GadgetRow = tables["dashboard_gadget"];
type GadgetBase = Omit<GadgetRow, "type" | "config">;

/**
 * A gadget with its config read through its type's schema. One whose type this
 * version doesn't know, or whose config no longer fits, comes back as
 * "unsupported" so the dashboard still opens and the owner can remove it.
 */
export type DashboardGadget = GadgetBase &
	(
		| {
				[T in GadgetTypeName]: { type: T; config: GadgetConfig<T> };
		  }[GadgetTypeName]
		| { type: "unsupported"; config: { type: string } }
	);

export type DashboardWithGadgets = Dashboard & { gadgets: DashboardGadget[] };

function readGadget(row: GadgetRow): DashboardGadget {
	const { type, config, ...rest } = row;
	if (isGadgetTypeName(type)) {
		let json: unknown;
		try {
			json = JSON.parse(config);
		} catch {
			json = undefined;
		}
		const parsed = v.safeParse(gadgetTypes[type].config, json);
		if (parsed.success) {
			return { ...rest, type, config: parsed.output } as DashboardGadget;
		}
	}
	return { ...rest, type: "unsupported", config: { type } };
}

function parseConfig(type: GadgetTypeName, config: unknown) {
	const parsed = v.safeParse(gadgetTypes[type].config, config);
	if (!parsed.success) {
		throw new ORPCError("BAD_REQUEST", {
			message: parsed.issues.map((issue) => issue.message).join(" "),
		});
	}
	const json = JSON.stringify(parsed.output);
	if (json.length > MAX_CONFIG_LENGTH) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The settings are too long.",
		});
	}
	return json;
}

// Like access.ts: a visitor is asked to sign in whether or not it exists, and
// someone signed in who can't see it hears that it doesn't exist.
const hidden = (viewer: Viewer) =>
	new ORPCError(viewer.kind === "anonymous" ? "UNAUTHORIZED" : "NOT_FOUND");

const managesWorkspace = (access: Access) =>
	access.kind === "instanceAdmin" ||
	(access.kind === "member" && roleHasPermission(access.role, "space:update"));

// Its owner edits a dashboard. A shared one belongs to the team too, so the
// workspace's admins can tidy it up or remove it. Reading from outside the
// workspace never edits.
function canEditDashboard(
	viewer: Viewer,
	access: Access,
	dashboard: tables["dashboard"],
) {
	if (viewer.kind === "anonymous" || access.kind === "public") return false;
	return (
		dashboard.userId === viewer.userId ||
		(dashboard.shared === 1 && managesWorkspace(access))
	);
}

/**
 * The owner sees their dashboard. A shared one is seen by workspace members,
 * and on a public workspace by anyone, signed in or not, who reads it from
 * outside.
 */
async function requireVisibleDashboard(headers: Headers, id: string) {
	const viewer = await resolveViewer(headers);
	const dashboard = (await sql`SELECT * FROM dashboard WHERE id = ${id}`)[0] as
		| tables["dashboard"]
		| undefined;
	const isOwner = viewer.kind === "user" && dashboard?.userId === viewer.userId;
	if (!dashboard || (dashboard.shared === 0 && !isOwner)) {
		throw hidden(viewer);
	}
	const { access, workspace } = await requireWorkspacePermission(
		headers,
		dashboard.workspaceId,
		"space:read",
		{ public: true },
	);
	// Someone who left the workspace no longer sees what they kept private.
	if (access.kind === "public" && dashboard.shared === 0) {
		throw hidden(viewer);
	}
	return {
		viewer,
		access,
		dashboard,
		workspace,
		canEdit: canEditDashboard(viewer, access, dashboard),
	};
}

async function requireEditableDashboard(headers: Headers, id: string) {
	const found = await requireVisibleDashboard(headers, id);
	const { viewer } = found;
	if (viewer.kind === "anonymous") throw new ORPCError("UNAUTHORIZED");
	if (!found.canEdit) {
		throw new ORPCError("FORBIDDEN", {
			message:
				"Only the dashboard's owner, or a workspace admin once it's shared, can change it.",
		});
	}
	return { ...found, caller: { userId: viewer.userId } };
}

async function requireEditableGadget(headers: Headers, id: string) {
	const gadget = (
		await sql`SELECT * FROM dashboard_gadget WHERE id = ${id}`
	)[0] as GadgetRow | undefined;
	if (!gadget) throw hidden(await resolveViewer(headers));
	const found = await requireEditableDashboard(headers, gadget.dashboardId);
	return { ...found, gadget };
}

const gadgetsOf = async (dashboardId: string) =>
	(
		(await sql`
			SELECT * FROM dashboard_gadget
			WHERE dashboardId = ${dashboardId}
			ORDER BY position, createdAt, id
		`) as GadgetRow[]
	).map(readGadget);

const touch = (dashboardId: string) =>
	sql`UPDATE dashboard SET updatedAt = ${Date.now()} WHERE id = ${dashboardId}`;

/**
 * The dashboards the caller sees in a workspace: their own and every shared
 * one. Someone reading a public workspace from outside sees the shared ones.
 */
export const findDashboards = base
	.input(v.object({ workspaceId: v.string() }))
	.handler(async ({ input, context }): Promise<Dashboard[]> => {
		const { viewer, access } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
			{ public: true },
		);
		const userId =
			viewer.kind === "user" && access.kind !== "public" ? viewer.userId : null;
		const rows = (await sql`
			SELECT * FROM dashboard
			WHERE workspaceId = ${input.workspaceId}
				AND (shared = 1 OR userId = ${userId})
			ORDER BY name COLLATE NOCASE, id
		`) as tables["dashboard"][];
		return rows.map((row) => ({
			...row,
			canEdit: canEditDashboard(viewer, access, row),
		}));
	});

export const getDashboard = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }): Promise<DashboardWithGadgets> => {
		const { dashboard, canEdit } = await requireVisibleDashboard(
			context.headers,
			input.id,
		);
		return { ...dashboard, canEdit, gadgets: await gadgetsOf(dashboard.id) };
	});

export const createDashboard = base
	.input(v.object({ workspaceId: NonEmpty, name: Name }))
	.handler(async ({ input, context }): Promise<Dashboard> => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		const now = Date.now();
		const row: tables["dashboard"] = {
			id: crypto.randomUUID(),
			workspaceId: workspace.id,
			userId: caller.userId,
			name: input.name,
			shared: 0,
			createdAt: now,
			updatedAt: now,
		};
		await sql`INSERT INTO dashboard ${sql(row)}`;
		return { ...row, canEdit: true };
	});

export const updateDashboard = base
	.input(
		v.object({
			id: NonEmpty,
			name: v.optional(Name),
			shared: v.optional(v.boolean()),
		}),
	)
	.handler(async ({ input, context }): Promise<Dashboard> => {
		const { viewer, access, dashboard } = await requireEditableDashboard(
			context.headers,
			input.id,
		);
		// Sharing puts the dashboard in front of the whole workspace, so it takes
		// someone who can change the workspace's work, not a guest.
		if (input.shared === true && dashboard.shared === 0) {
			await requireWorkspacePermission(
				context.headers,
				dashboard.workspaceId,
				"content:write",
			);
		}
		const set = (field: "name" | "shared") =>
			input[field] === undefined ? 0 : 1;
		const row = await sql.begin(async (tx) => {
			const row = (
				(await tx`
					UPDATE dashboard SET
						name = CASE WHEN ${set("name")} = 1 THEN ${input.name ?? null} ELSE name END,
						shared = CASE WHEN ${set("shared")} = 1 THEN ${input.shared ? 1 : 0} ELSE shared END,
						updatedAt = ${Date.now()}
					WHERE id = ${dashboard.id}
					RETURNING *
				`) as tables["dashboard"][]
			)[0];
			// A private dashboard can't be everyone's home. Clearing it here means
			// sharing it again later doesn't quietly bring it back.
			if (row?.shared === 0) {
				await tx`
					UPDATE workspace SET homeDashboardId = NULL
					WHERE homeDashboardId = ${dashboard.id}
				`;
			}
			return row;
		});
		if (!row) throw new ORPCError("NOT_FOUND");
		return { ...row, canEdit: canEditDashboard(viewer, access, row) };
	});

export const deleteDashboard = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { dashboard } = await requireEditableDashboard(
			context.headers,
			input.id,
		);
		await sql`DELETE FROM dashboard WHERE id = ${dashboard.id}`;
		return { id: dashboard.id };
	});

const COPY_SUFFIX = " (copy)";

/**
 * Copies a dashboard the caller sees, gadgets and layout included, into a new
 * private dashboard of their own, so a member can start from a shared one.
 */
export const duplicateDashboard = base
	.input(v.object({ id: NonEmpty, name: v.optional(Name) }))
	.handler(async ({ input, context }): Promise<Dashboard> => {
		const { viewer, access, dashboard } = await requireVisibleDashboard(
			context.headers,
			input.id,
		);
		// Only members keep dashboards in a workspace.
		if (viewer.kind === "anonymous") throw new ORPCError("UNAUTHORIZED");
		if (access.kind === "public") throw new ORPCError("FORBIDDEN");
		const name =
			input.name ??
			`${dashboard.name.slice(0, 60 - COPY_SUFFIX.length)}${COPY_SUFFIX}`;
		const now = Date.now();
		const row: tables["dashboard"] = {
			id: crypto.randomUUID(),
			workspaceId: dashboard.workspaceId,
			userId: viewer.userId,
			name,
			shared: 0,
			createdAt: now,
			updatedAt: now,
		};
		await sql.begin(async (tx) => {
			await tx`INSERT INTO dashboard ${tx(row)}`;
			const gadgets = (await tx`
				SELECT * FROM dashboard_gadget WHERE dashboardId = ${dashboard.id}
			`) as GadgetRow[];
			// Rows are copied as stored, so a gadget this version can't read still
			// comes along for a newer version to show.
			for (const gadget of gadgets) {
				await tx`INSERT INTO dashboard_gadget ${tx({
					...gadget,
					id: crypto.randomUUID(),
					dashboardId: row.id,
					createdAt: now,
					updatedAt: now,
				})}`;
			}
		});
		return { ...row, canEdit: true };
	});

type HomeDashboard = Pick<tables["dashboard"], "id" | "name">;

export type DashboardHome = {
	/** What the workspace's home page opens on for the caller, or null for the
	 *  regular workspace page. */
	dashboard: HomeDashboard | null;
	/** Whether that is the caller's own choice or the workspace's default. */
	source: "personal" | "workspace" | null;
	/** The caller chose the regular workspace page over the workspace default. */
	overview: boolean;
	/** The workspace's default home, when one is set and still shared. */
	workspaceDefault: HomeDashboard | null;
};

// A choice of a dashboard the caller can no longer see (it went private, or
// the caller lost access) falls through to the workspace default, and a default
// that isn't shared any more counts as none.
async function resolveHome(
	userId: string,
	workspace: tables["workspace"],
): Promise<DashboardHome> {
	const workspaceDefault =
		workspace.homeDashboardId === null
			? undefined
			: ((
					await sql`
						SELECT id, name FROM dashboard
						WHERE id = ${workspace.homeDashboardId} AND shared = 1
					`
				)[0] as HomeDashboard | undefined);
	const choice = (
		await sql`
			SELECT dashboard_home.dashboardId, dashboard.name
			FROM dashboard_home
			LEFT JOIN dashboard ON dashboard.id = dashboard_home.dashboardId
				AND dashboard.workspaceId = dashboard_home.workspaceId
				AND (dashboard.shared = 1 OR dashboard.userId = ${userId})
			WHERE dashboard_home.workspaceId = ${workspace.id}
				AND dashboard_home.userId = ${userId}
		`
	)[0] as { dashboardId: string | null; name: string | null } | undefined;
	const base = { workspaceDefault: workspaceDefault ?? null };
	if (choice?.dashboardId === null) {
		return { ...base, dashboard: null, source: null, overview: true };
	}
	if (choice?.dashboardId && choice.name !== null) {
		return {
			...base,
			dashboard: { id: choice.dashboardId, name: choice.name },
			source: "personal",
			overview: false,
		};
	}
	return {
		...base,
		dashboard: workspaceDefault ?? null,
		source: workspaceDefault ? "workspace" : null,
		overview: false,
	};
}

/**
 * What the workspace home opens on for the caller. Only members have a home
 * dashboard; anyone reading from outside gets the regular page.
 */
export const getHome = base
	.input(v.object({ workspaceId: NonEmpty }))
	.handler(async ({ input, context }): Promise<DashboardHome> => {
		const { viewer, access, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
			{ public: true },
		);
		if (viewer.kind === "anonymous" || access.kind === "public") {
			return {
				dashboard: null,
				source: null,
				overview: false,
				workspaceDefault: null,
			};
		}
		return resolveHome(viewer.userId, workspace);
	});

/**
 * The caller's own home in a workspace: a dashboard they see, "overview" for
 * the regular workspace page, or "default" to follow the workspace's default.
 */
export const setHome = base
	.input(
		v.object({
			workspaceId: NonEmpty,
			home: v.union([
				v.picklist(["default", "overview"]),
				v.object({ dashboardId: NonEmpty }),
			]),
		}),
	)
	.handler(async ({ input, context }): Promise<DashboardHome> => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		const { home } = input;
		if (home === "default") {
			await sql`
				DELETE FROM dashboard_home
				WHERE workspaceId = ${workspace.id} AND userId = ${caller.userId}
			`;
			return resolveHome(caller.userId, workspace);
		}
		let dashboardId: string | null = null;
		if (home !== "overview") {
			const { dashboard } = await requireVisibleDashboard(
				context.headers,
				home.dashboardId,
			);
			if (dashboard.workspaceId !== workspace.id) {
				throw new ORPCError("NOT_FOUND");
			}
			dashboardId = dashboard.id;
		}
		const row: tables["dashboard_home"] = {
			workspaceId: workspace.id,
			userId: caller.userId,
			dashboardId,
			updatedAt: Date.now(),
		};
		await sql`
			INSERT INTO dashboard_home ${sql(row)}
			ON CONFLICT (workspaceId, userId) DO UPDATE SET
				dashboardId = excluded.dashboardId,
				updatedAt = excluded.updatedAt
		`;
		return resolveHome(caller.userId, workspace);
	});

/**
 * The home of members who haven't chosen their own, set by a workspace admin:
 * a shared dashboard of the workspace, or null for the regular page.
 */
export const setWorkspaceHome = base
	.input(v.object({ workspaceId: NonEmpty, dashboardId: v.nullable(NonEmpty) }))
	.handler(async ({ input, context }) => {
		const { workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:update",
		);
		if (input.dashboardId !== null) {
			const dashboard = (
				await sql`
					SELECT id FROM dashboard
					WHERE id = ${input.dashboardId}
						AND workspaceId = ${workspace.id}
						AND shared = 1
				`
			)[0];
			if (!dashboard) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Only a dashboard shared with the workspace can be its home.",
				});
			}
		}
		await sql`
			UPDATE workspace SET homeDashboardId = ${input.dashboardId}
			WHERE id = ${workspace.id}
		`;
		return { homeDashboardId: input.dashboardId };
	});

/** Adds a gadget at the end of the dashboard, in its type's default size. */
export const addGadget = base
	.input(
		v.object({
			dashboardId: NonEmpty,
			type: v.picklist(GADGET_TYPE_NAMES),
			title: Title,
			config: v.unknown(),
		}),
	)
	.handler(async ({ input, context }): Promise<DashboardGadget> => {
		const { dashboard } = await requireEditableDashboard(
			context.headers,
			input.dashboardId,
		);
		const config = parseConfig(input.type, input.config);
		const { width, height } = gadgetTypes[input.type].defaultSize;
		const now = Date.now();
		const row = await sql.begin(async (tx) => {
			const [{ count, next }] = (await tx`
				SELECT count(*) AS count, coalesce(max(position) + 1, 0) AS next
				FROM dashboard_gadget WHERE dashboardId = ${dashboard.id}
			`) as [{ count: number; next: number }];
			if (count >= MAX_GADGETS) {
				throw new ORPCError("BAD_REQUEST", {
					message: `A dashboard holds up to ${MAX_GADGETS} gadgets.`,
				});
			}
			const row: GadgetRow = {
				id: crypto.randomUUID(),
				dashboardId: dashboard.id,
				type: input.type,
				title: input.title,
				config,
				position: next,
				width,
				height,
				createdAt: now,
				updatedAt: now,
			};
			await tx`INSERT INTO dashboard_gadget ${tx(row)}`;
			await tx`UPDATE dashboard SET updatedAt = ${now} WHERE id = ${dashboard.id}`;
			return row;
		});
		return readGadget(row);
	});

/** Changes a gadget's title or settings. Its type stays. */
export const updateGadget = base
	.input(
		v.object({
			id: NonEmpty,
			title: v.optional(Title),
			config: v.optional(v.unknown()),
		}),
	)
	.handler(async ({ input, context }): Promise<DashboardGadget> => {
		const { gadget } = await requireEditableGadget(context.headers, input.id);
		let config: string | null = null;
		if (input.config !== undefined) {
			if (!isGadgetTypeName(gadget.type)) {
				throw new ORPCError("BAD_REQUEST", {
					message: "This gadget's type isn't available any more.",
				});
			}
			config = parseConfig(gadget.type, input.config);
		}
		const row = (
			(await sql`
				UPDATE dashboard_gadget SET
					title = coalesce(${input.title ?? null}, title),
					config = coalesce(${config}, config),
					updatedAt = ${Date.now()}
				WHERE id = ${gadget.id}
				RETURNING *
			`) as GadgetRow[]
		)[0];
		if (!row) throw new ORPCError("NOT_FOUND");
		await touch(gadget.dashboardId);
		return readGadget(row);
	});

export const removeGadget = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { gadget } = await requireEditableGadget(context.headers, input.id);
		await sql`DELETE FROM dashboard_gadget WHERE id = ${gadget.id}`;
		await touch(gadget.dashboardId);
		return { id: gadget.id };
	});

/**
 * Sets every gadget's order and size at once: the list names each of the
 * dashboard's gadgets once, in the order they fill the grid. A gadget's
 * updatedAt stays, since it marks a change to what the gadget shows.
 */
export const arrangeGadgets = base
	.input(
		v.object({
			dashboardId: NonEmpty,
			gadgets: v.pipe(
				v.array(v.object({ id: NonEmpty, width: Width, height: Height })),
				v.maxLength(MAX_GADGETS),
			),
		}),
	)
	.handler(async ({ input, context }): Promise<DashboardGadget[]> => {
		const { dashboard } = await requireEditableDashboard(
			context.headers,
			input.dashboardId,
		);
		const now = Date.now();
		await sql.begin(async (tx) => {
			const ids = (
				(await tx`
					SELECT id FROM dashboard_gadget WHERE dashboardId = ${dashboard.id}
				`) as { id: string }[]
			).map((row) => row.id);
			const sent = new Set(input.gadgets.map((gadget) => gadget.id));
			if (
				sent.size !== input.gadgets.length ||
				sent.size !== ids.length ||
				ids.some((id) => !sent.has(id))
			) {
				throw new ORPCError("CONFLICT", {
					message: "The dashboard changed. Reload it and try again.",
				});
			}
			for (const [position, gadget] of input.gadgets.entries()) {
				await tx`
					UPDATE dashboard_gadget SET
						position = ${position},
						width = ${gadget.width},
						height = ${gadget.height}
					WHERE id = ${gadget.id}
				`;
			}
			await tx`UPDATE dashboard SET updatedAt = ${now} WHERE id = ${dashboard.id}`;
		});
		return gadgetsOf(dashboard.id);
	});

/**
 * Runs one gadget's query as the caller, so it only ever shows what they can
 * read, whoever owns the dashboard. `today` is the caller's calendar day for
 * relative filters; it defaults to the server's UTC day.
 */
export const runGadget = base
	.input(v.object({ id: NonEmpty, today: v.optional(Day) }))
	.handler(async ({ input, context }): Promise<GadgetResult> => {
		const row = (
			await sql`SELECT * FROM dashboard_gadget WHERE id = ${input.id}`
		)[0] as GadgetRow | undefined;
		if (!row) throw new ORPCError("NOT_FOUND");
		const { viewer, access, workspace } = await requireVisibleDashboard(
			context.headers,
			row.dashboardId,
		);
		const gadget = readGadget(row);
		if (gadget.type === "unsupported") {
			throw new ORPCError("BAD_REQUEST", {
				message: "This gadget's type isn't available.",
			});
		}
		const gadgetContext = {
			// Someone reading from outside the workspace reads as a visitor, so
			// gadgets show them public projects only, even when they're signed in.
			userId:
				viewer.kind === "user" && access.kind !== "public"
					? viewer.userId
					: null,
			workspace,
			today: input.today ?? new Date().toISOString().slice(0, 10),
		};
		return runKnownGadget(gadget, gadgetContext);
	});

// One generic call keeps each type's config paired with its own run.
async function runKnownGadget<T extends GadgetTypeName>(
	gadget: { type: T; config: GadgetConfig<T> },
	gadgetContext: Parameters<(typeof gadgetTypes)[T]["run"]>[0],
): Promise<GadgetResult> {
	const type = gadgetTypes[gadget.type] as unknown as {
		run: (
			context: typeof gadgetContext,
			config: GadgetConfig<T>,
		) => Promise<unknown>;
	};
	const data = await type.run(gadgetContext, gadget.config);
	return { type: gadget.type, data } as GadgetResult;
}
