import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireUser, requireWorkspacePermission } from "../lib/access";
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
	/** Whether the viewer may rename, rearrange or delete it: only its owner. */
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

// The owner sees their dashboard; workspace members see a shared one.
async function requireVisibleDashboard(headers: Headers, id: string) {
	const caller = await requireUser(headers);
	const dashboard = (await sql`SELECT * FROM dashboard WHERE id = ${id}`)[0] as
		| tables["dashboard"]
		| undefined;
	if (
		!dashboard ||
		(dashboard.shared === 0 && dashboard.userId !== caller.userId)
	) {
		throw new ORPCError("NOT_FOUND");
	}
	const { workspace } = await requireWorkspacePermission(
		headers,
		dashboard.workspaceId,
		"space:read",
	);
	return { caller, dashboard, workspace };
}

async function requireOwnDashboard(headers: Headers, id: string) {
	const found = await requireVisibleDashboard(headers, id);
	if (found.dashboard.userId !== found.caller.userId) {
		throw new ORPCError("FORBIDDEN", {
			message: "Only the dashboard's owner can change it.",
		});
	}
	return found;
}

async function requireOwnGadget(headers: Headers, id: string) {
	const gadget = (
		await sql`SELECT * FROM dashboard_gadget WHERE id = ${id}`
	)[0] as GadgetRow | undefined;
	if (!gadget) throw new ORPCError("NOT_FOUND");
	const found = await requireOwnDashboard(headers, gadget.dashboardId);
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

/** The dashboards the caller sees in a workspace: their own and every shared one. */
export const findDashboards = base
	.input(v.object({ workspaceId: v.string() }))
	.handler(async ({ input, context }): Promise<Dashboard[]> => {
		const { caller } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		const rows = (await sql`
			SELECT * FROM dashboard
			WHERE workspaceId = ${input.workspaceId}
				AND (shared = 1 OR userId = ${caller.userId})
			ORDER BY name COLLATE NOCASE, id
		`) as tables["dashboard"][];
		return rows.map((row) => ({
			...row,
			canEdit: row.userId === caller.userId,
		}));
	});

export const getDashboard = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }): Promise<DashboardWithGadgets> => {
		const { caller, dashboard } = await requireVisibleDashboard(
			context.headers,
			input.id,
		);
		return {
			...dashboard,
			canEdit: dashboard.userId === caller.userId,
			gadgets: await gadgetsOf(dashboard.id),
		};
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
		const { dashboard } = await requireOwnDashboard(context.headers, input.id);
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
		const row = (
			(await sql`
				UPDATE dashboard SET
					name = CASE WHEN ${set("name")} = 1 THEN ${input.name ?? null} ELSE name END,
					shared = CASE WHEN ${set("shared")} = 1 THEN ${input.shared ? 1 : 0} ELSE shared END,
					updatedAt = ${Date.now()}
				WHERE id = ${dashboard.id}
				RETURNING *
			`) as tables["dashboard"][]
		)[0];
		if (!row) throw new ORPCError("NOT_FOUND");
		return { ...row, canEdit: true };
	});

export const deleteDashboard = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { dashboard } = await requireOwnDashboard(context.headers, input.id);
		await sql`DELETE FROM dashboard WHERE id = ${dashboard.id}`;
		return { id: dashboard.id };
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
		const { dashboard } = await requireOwnDashboard(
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
		const { gadget } = await requireOwnGadget(context.headers, input.id);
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
		const { gadget } = await requireOwnGadget(context.headers, input.id);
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
		const { dashboard } = await requireOwnDashboard(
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
		const { caller, workspace } = await requireVisibleDashboard(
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
			userId: caller.userId,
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
