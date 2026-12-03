// Time-based one-time passwords (RFC 6238) as authenticator apps expect them:
// HMAC-SHA1, six digits, a new code every 30 seconds.
import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;
const DIGITS = 6;

export function generateTotpSecret(): string {
	// 160 bits, the size RFC 4226 recommends, which is 32 base32 characters.
	const bytes = crypto.getRandomValues(new Uint8Array(20));
	let bits = 0;
	let value = 0;
	let secret = "";
	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			secret += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	return secret;
}

function decodeBase32(secret: string): Buffer {
	const bytes: number[] = [];
	let bits = 0;
	let value = 0;
	for (const char of secret) {
		const index = BASE32.indexOf(char);
		if (index === -1) throw new Error("Invalid base32 secret");
		value = (value << 5) | index;
		bits += 5;
		if (bits >= 8) {
			bytes.push((value >>> (bits - 8)) & 255);
			bits -= 8;
		}
	}
	return Buffer.from(bytes);
}

export function totpStep(now = Date.now()): number {
	return Math.floor(now / 1000 / STEP_SECONDS);
}

export function totpCode(secret: string, step: number): string {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(step));
	const hmac = createHmac("sha1", decodeBase32(secret))
		.update(counter)
		.digest();
	const offset = (hmac[hmac.length - 1] ?? 0) & 15;
	const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
	return (binary % 10 ** DIGITS).toString().padStart(DIGITS, "0");
}

/**
 * The step a code belongs to, or null if it isn't valid now. One step either
 * side is accepted for clock drift. Steps at or before `afterStep` are refused,
 * so a code that was already used can't be replayed.
 */
export function matchTotpStep(
	secret: string,
	code: string,
	afterStep: number,
	now = Date.now(),
): number | null {
	if (!/^\d{6}$/.test(code)) return null;
	const current = totpStep(now);
	for (const step of [current - 1, current, current + 1]) {
		if (step > afterStep && totpCode(secret, step) === code) return step;
	}
	return null;
}

export function totpUri(secret: string, issuer: string, account: string) {
	const label = encodeURIComponent(`${issuer}:${account}`);
	const params = new URLSearchParams({
		secret,
		issuer,
		algorithm: "SHA1",
		digits: String(DIGITS),
		period: String(STEP_SECONDS),
	});
	return `otpauth://totp/${label}?${params}`;
}
