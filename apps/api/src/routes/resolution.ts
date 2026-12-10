import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { SQL } from "bun";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { resolutionsOf } from "../lib/resolution";
import { base } from "../orpc";

const sql = new DB().sqlite;

const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(32));

const nameTaken = (name: string) =>
	new ORPCError("CONFLICT", {
		message: `This project already has a resolution named "${name}"`,
	});

const isUniqueViolation = (error: unknown) =>
	error instanceof SQL.SQLiteError && error.code === "SQLITE_CONSTRAINT_UNIQUE";

async function requireManageableResolution(headers: Headers, id: string) {
	await requireUser(headers);
	const [resolution] = (await sql`
		SELECT * FROM resolution WHERE id = ${id}
	`) as tables["resolution"][];
	if (!resolution) throw new ORPCError("NOT_FOUND");
	await requireProjectPermission(headers, resolution.projectId, "space:update");
	return resolution;
}

export const findResolutions = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{ public: true },
		);
		return resolutionsOf(input.projectId);
	});

export const createResolution = base
	.input(v.object({ projectId: v.string(), name: Name }))
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:update",
		);
		try {
			// Under the write lock, so two added at once can't share a position.
			return await sql.begin("IMMEDIATE", async (tx) => {
				const [{ next }] = (await tx`
					SELECT COALESCE(MAX(position), -1) + 1 AS next
					FROM resolution WHERE projectId = ${input.projectId}
				`) as [{ next: number }];
				const resolution: tables["resolution"] = {
					id: crypto.randomUUID(),
					projectId: input.projectId,
					name: input.name,
					position: next,
				};
				await tx`INSERT INTO resolution ${tx(resolution)}`;
				return resolution;
			});
		} catch (error) {
			if (isUniqueViolation(error)) throw nameTaken(input.name);
			throw error;
		}
	});

export const updateResolution = base
	.input(v.object({ id: v.string(), name: Name }))
	.handler(async ({ input, context }) => {
		const resolution = await requireManageableResolution(
			context.headers,
			input.id,
		);
		try {
			await sql`UPDATE resolution SET name = ${input.name} WHERE id = ${resolution.id}`;
		} catch (error) {
			if (isUniqueViolation(error)) throw nameTaken(input.name);
			throw error;
		}
		return { ...resolution, name: input.name };
	});

export const deleteResolution = base
	.input(v.object({ id: v.string(), moveToResolutionId: v.string() }))
	.handler(async ({ input, context }) => {
		const resolution = await requireManageableResolution(
			context.headers,
			input.id,
		);
		// Checked under the write lock, so a delete running at the same time
		// can't remove the target between the check and the move.
		await sql.begin("IMMEDIATE", async (tx) => {
			const [target] = (await tx`
				SELECT id FROM resolution
				WHERE id = ${input.moveToResolutionId}
					AND projectId = ${resolution.projectId}
					AND id != ${resolution.id}
			`) as Pick<tables["resolution"], "id">[];
			if (!target) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Choose another resolution in this project for its work items",
				});
			}
			// Items in the trash too, so they come back with a resolution.
			await tx`UPDATE issue SET resolutionId = ${target.id} WHERE resolutionId = ${resolution.id}`;
			await tx`DELETE FROM resolution WHERE id = ${resolution.id}`;
		});
		return { id: resolution.id };
	});

export const reorderResolutions = base
	.input(
		v.object({ projectId: v.string(), resolutionIds: v.array(v.string()) }),
	)
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:update",
		);
		await sql.begin("IMMEDIATE", async (tx) => {
			const existing = await resolutionsOf(input.projectId, tx);
			const same =
				existing.length === input.resolutionIds.length &&
				new Set(input.resolutionIds).size === existing.length &&
				existing.every((resolution) =>
					input.resolutionIds.includes(resolution.id),
				);
			if (!same) {
				throw new ORPCError("BAD_REQUEST", {
					message: "The order must list every resolution in the project once",
				});
			}
			for (const [position, id] of input.resolutionIds.entries()) {
				await tx`UPDATE resolution SET position = ${position} WHERE id = ${id}`;
			}
		});
		return { success: true };
	});
