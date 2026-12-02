import * as v from "valibot";
import {
	deliveryParsers,
	GITHUB_FORMAT,
	hexSignatureMatches,
	type PayloadFormat,
} from "./github";

// What Gitea and Forgejo send, read without HTTP or the database. Their push,
// create and pull_request payloads follow GitHub's, so GitHub's parsers read
// them with a few differences.

const GITEA_FORMAT: PayloadFormat = {
	// Self-hosted forges often run on a LAN without TLS.
	webUrl: v.pipe(v.string(), v.url(), v.regex(/^https?:\/\//)),
	branchPath: "src/branch",
	// Gitea names a push to a pull request's branch "synchronized".
	pullRequestActions: [...GITHUB_FORMAT.pullRequestActions, "synchronized"],
};

const GITEA_PARSERS = deliveryParsers(GITEA_FORMAT);

/**
 * The event a delivery carries. Forgejo sends its own headers next to Gitea's.
 * Gitea folds pull request variants, like a synchronized branch, into
 * pull_request and tells them apart by the payload's action.
 */
export const giteaEvent = (headers: Headers) =>
	headers.get("x-forgejo-event") ?? headers.get("x-gitea-event") ?? "";

/** Null for an event this doesn't follow, or a payload of the wrong shape. */
export function parseGiteaDelivery(event: string, payload: unknown) {
	return GITEA_PARSERS[event]?.(payload) ?? null;
}

/** Gitea and Forgejo sign with a bare hex HMAC-SHA256 of the body. */
export function giteaSignatureMatches(
	secret: string,
	body: Uint8Array,
	headers: Headers,
) {
	const signature =
		headers.get("x-forgejo-signature") ?? headers.get("x-gitea-signature");
	return hexSignatureMatches(secret, body, signature);
}
