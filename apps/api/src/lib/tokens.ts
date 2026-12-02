import { createHash } from "node:crypto";
import * as v from "valibot";

// Real tokens are 43 characters. The cap stops huge strings being hashed and looked up.
export const SecretTokenInput = v.pipe(v.string(), v.maxLength(200));

export function createSecretToken() {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return Buffer.from(bytes).toString("base64url");
}

export function hashSecretToken(token: string) {
	return createHash("sha256").update(token).digest("hex");
}
