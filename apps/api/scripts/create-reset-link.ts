// Last-resort recovery for whoever runs the server, for when the only instance
// admin is locked out: bun run admin:reset-link <email> [--reset-two-factor]
import { existsSync } from "node:fs";
import { databasePath, type tables } from "@smelp/db";

const args = process.argv.slice(2);
const resetTwoFactor = args.includes("--reset-two-factor");
const email = args
	.find((arg) => !arg.startsWith("--"))
	?.trim()
	.toLowerCase();

if (!email) {
	console.error("usage: bun run admin:reset-link <email> [--reset-two-factor]");
	process.exit(1);
}

// Opening a missing file would create an empty database and report no account.
// The modules that open it are imported only after this check, since importing
// them connects.
if (!existsSync(databasePath())) {
	console.error(
		`No database at ${databasePath()}. Run this from the directory smelp runs in, or set DATABASE_PATH.`,
	);
	process.exit(1);
}

const { DB } = await import("@smelp/db");
const { createPasswordResetLink } = await import("../src/lib/password-reset");
const { removeTwoFactor } = await import("../src/lib/two-factor");

const sql = new DB().sqlite;
const user = (await sql`SELECT id FROM auth_user WHERE email = ${email}`)[0] as
	| Pick<tables["auth_user"], "id">
	| undefined;

if (!user) {
	console.error(`No account found for ${email}`);
	process.exit(1);
}

const { token } = await createPasswordResetLink(user.id, null);

// For an admin who lost both their authenticator and their recovery codes.
if (resetTwoFactor) {
	await removeTwoFactor(user.id);
	console.log(`Two-factor authentication is off for ${email}.`);
}

console.log("Add this to your smelp address. It works once, for 24 hours:");
console.log(`/reset-password/${token}`);
process.exit(0);
