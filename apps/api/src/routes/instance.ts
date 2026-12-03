import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireInstanceAdmin } from "../lib/access";
import { listBackups } from "../lib/backup-downloads";
import { useSecureCookies } from "../lib/cookies";
import { isTimeZone } from "../lib/email-digest";
import { markEmailVerified } from "../lib/email-verification";
import {
	isFirstRun,
	isInstancePublic,
	isSignupOpen,
	setInstancePublic,
	setSignupOpen,
} from "../lib/instance";
import {
	isMailEnabled,
	sendMailOrThrow,
	sendPasswordResetEmail,
} from "../lib/mail";
import {
	copyBackupOffsite,
	isOffsiteSetByEnvironment,
	offsiteStatus,
	savedOffsiteSettings,
	saveOffsiteSettings,
	testOffsiteConnection,
} from "../lib/offsite-backups";
import { createPasswordResetLink } from "../lib/password-reset";
import { enforceRateLimit, RateLimiter } from "../lib/rate-limit";
import {
	backupSchedule,
	changeBackupSchedule,
	lastBackup,
	takeBackup,
} from "../lib/scheduled-backups";
import { removeTwoFactor } from "../lib/two-factor";
import { version } from "../lib/version";
import { base } from "../orpc";

const sql = new DB().sqlite;

// Public: the sign-in and sign-up pages need this before anyone is signed in.
export const findInstanceStatus = base.handler(async () => ({
	needsSetup: await isFirstRun(),
	signupOpen: await isSignupOpen(),
	publicAccess: await isInstancePublic(),
	emailEnabled: isMailEnabled(),
	secureCookies: useSecureCookies(),
}));

// Admins only: a version number tells an attacker which known bugs to try.
export const findInstanceVersion = base.handler(async ({ context }) => {
	await requireInstanceAdmin(context.headers);
	return { version };
});

export const updateInstance = base
	.input(
		v.object({
			signupOpen: v.optional(v.boolean()),
			publicAccess: v.optional(v.boolean()),
		}),
	)
	.handler(async ({ input, context }) => {
		await requireInstanceAdmin(context.headers);
		if (input.signupOpen !== undefined) await setSignupOpen(input.signupOpen);
		if (input.publicAccess !== undefined) {
			await setInstancePublic(input.publicAccess);
		}
		return {
			signupOpen: await isSignupOpen(),
			publicAccess: await isInstancePublic(),
		};
	});

// Public: where a visitor without an account can start. Empty while the instance
// keeps public access off, whatever the workspaces have chosen.
export const findPublicWorkspaces = base.handler(async () => {
	if (!(await isInstancePublic())) return [];
	return (await sql`
		SELECT id, name, image FROM workspace WHERE public = 1 ORDER BY name, id
	`) as Pick<tables["workspace"], "id" | "name" | "image">[];
});

export const findInstanceUsers = base.handler(async ({ context }) => {
	await requireInstanceAdmin(context.headers);

	return (await sql`
		SELECT id, fullName, displayName, email, role, image, emailVerified, createdAt,
			EXISTS (
				SELECT 1 FROM auth_two_factor
				WHERE auth_two_factor.userId = auth_user.id AND enabledAt IS NOT NULL
			) AS twoFactorEnabled
		FROM auth_user
		ORDER BY createdAt ASC
	`) as (Pick<
		tables["auth_user"],
		| "id"
		| "fullName"
		| "displayName"
		| "email"
		| "role"
		| "image"
		| "emailVerified"
		| "createdAt"
	> & { twoFactorEnabled: 0 | 1 })[];
});

// For someone who lost their authenticator and their recovery codes. They sign
// in with just their password afterwards, and can turn two-factor on again.
export const resetTwoFactor = base
	.input(v.object({ userId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireInstanceAdmin(context.headers);
		const user = (
			await sql`SELECT id FROM auth_user WHERE id = ${input.userId}`
		)[0];
		if (!user) throw new ORPCError("NOT_FOUND");
		await removeTwoFactor(input.userId);
		return { success: true };
	});

// For when someone can't get the email, or the admin knows the address is theirs.
export const markEmailVerifiedByAdmin = base
	.input(v.object({ userId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireInstanceAdmin(context.headers);
		if (!(await markEmailVerified(input.userId))) {
			throw new ORPCError("NOT_FOUND");
		}
		return { success: true };
	});

export const createPasswordReset = base
	.input(v.object({ userId: v.string() }))
	.handler(async ({ input, context }) => {
		const session = await requireInstanceAdmin(context.headers);

		const user = (
			await sql`SELECT id, email FROM auth_user WHERE id = ${input.userId}`
		)[0] as Pick<tables["auth_user"], "id" | "email"> | undefined;
		if (!user) throw new ORPCError("NOT_FOUND");

		const link = await createPasswordResetLink(user.id, session.userId);
		const emailDelivery = await sendPasswordResetEmail({
			to: user.email,
			token: link.token,
		});
		return { ...link, emailDelivery };
	});

// Lets whoever runs the server check their settings before relying on them. The
// message goes only to the instance admin, who already controls those settings.
export const sendTestEmail = base.handler(async ({ context }) => {
	const session = await requireInstanceAdmin(context.headers);
	if (!isMailEnabled()) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Email isn't set up on this server.",
		});
	}

	const admin = (
		await sql`SELECT email FROM auth_user WHERE id = ${session.userId}`
	)[0] as Pick<tables["auth_user"], "email">;
	try {
		await sendMailOrThrow({
			to: admin.email,
			subject: "smelp test email",
			text: "Email from your smelp server is working.",
		});
	} catch (error) {
		throw new ORPCError("BAD_REQUEST", {
			message: `Couldn't send: ${error instanceof Error ? error.message : "unknown error"}`,
		});
	}
	return { to: admin.email };
});

const backupsState = async () => ({
	schedule: await backupSchedule(),
	last: (await lastBackup()) ?? null,
	files: listBackups(),
	offsite: await offsiteStatus(),
});

// The schedule, how the last backup went, scheduled or not, and the backups on disk.
export const findInstanceBackups = base.handler(async ({ context }) => {
	await requireInstanceAdmin(context.headers);
	return backupsState();
});

// Each backup copies the whole database and blocks the server while it does, so
// even admins get only a few in a row.
const backupsByHand = new RateLimiter(5, 15 * 60 * 1000);

// Kept until deleted by hand: only scheduled backups are pruned.
export const backUpInstanceNow = base.handler(async ({ context }) => {
	await requireInstanceAdmin(context.headers);
	enforceRateLimit(backupsByHand, "instance");
	const result = await takeBackup();
	if (!result.ok) {
		throw new ORPCError("INTERNAL_SERVER_ERROR", {
			message: `The backup failed: ${result.error}`,
		});
	}
	// Not awaited: a large upload would hold the request open. The admin page
	// polls while it runs, and it records how it went like a scheduled one.
	if (result.file) void copyBackupOffsite(result.file);
	return backupsState();
});

export const updateInstanceBackups = base
	.input(
		v.object({
			frequency: v.picklist(["off", "hourly", "daily"]),
			hour: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(23)),
			timeZone: v.pipe(
				v.string(),
				v.maxLength(100),
				v.check(isTimeZone, "Unknown time zone"),
			),
			keep: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000)),
		}),
	)
	.handler(async ({ input, context }) => {
		await requireInstanceAdmin(context.headers);
		await changeBackupSchedule(input);
		return backupsState();
	});

const optionalSecret = v.optional(v.pipe(v.string(), v.maxLength(500)));

// Blank credentials keep the saved ones, which are never sent back to the page.
export const updateInstanceOffsiteBackups = base
	.input(
		v.nullable(
			v.object({
				endpoint: v.union([
					v.literal(""),
					v.pipe(
						v.string(),
						v.maxLength(500),
						v.url(
							"Enter the endpoint as a full address, like https://s3.example.com",
						),
						v.regex(
							/^https?:\/\//,
							"The endpoint must start with http:// or https://",
						),
					),
				]),
				bucket: v.pipe(
					v.string(),
					v.trim(),
					v.minLength(1, "Enter a bucket name."),
					v.maxLength(255),
				),
				region: v.pipe(v.string(), v.trim(), v.maxLength(100)),
				prefix: v.pipe(v.string(), v.maxLength(500)),
				accessKeyId: optionalSecret,
				secretAccessKey: optionalSecret,
			}),
		),
	)
	.handler(async ({ input, context }) => {
		await requireInstanceAdmin(context.headers);
		if (isOffsiteSetByEnvironment()) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Backup storage is set by BACKUP_S3_* variables on the server, so change it there.",
			});
		}
		if (!input) {
			await saveOffsiteSettings(null);
			return backupsState();
		}
		const saved = await savedOffsiteSettings();
		const accessKeyId = input.accessKeyId?.trim() || saved?.accessKeyId;
		const secretAccessKey = input.secretAccessKey || saved?.secretAccessKey;
		if (!accessKeyId || !secretAccessKey) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Enter the access key ID and secret access key.",
			});
		}
		await saveOffsiteSettings({
			endpoint: input.endpoint,
			bucket: input.bucket,
			region: input.region,
			prefix: input.prefix,
			accessKeyId,
			secretAccessKey,
		});
		return backupsState();
	});

const connectionTests = new RateLimiter(10, 15 * 60 * 1000);

export const testInstanceOffsiteBackups = base.handler(async ({ context }) => {
	await requireInstanceAdmin(context.headers);
	enforceRateLimit(connectionTests, "instance");
	try {
		return await testOffsiteConnection();
	} catch (error) {
		throw new ORPCError("BAD_REQUEST", {
			message: `Couldn't reach the bucket: ${error instanceof Error ? error.message : "unknown error"}`,
		});
	}
});
