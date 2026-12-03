import { ORPCError } from "@orpc/server";
import * as v from "valibot";
import { requireSession } from "../../lib/access";
import { outboundRefusal } from "../../lib/outbound-address";
import { subscribe, unsubscribe, vapidKeys } from "../../lib/push";
import { isAuthSecret, isP256PublicKey } from "../../lib/web-push";
import { base } from "../../orpc";

const endpoint = v.pipe(
	v.string(),
	v.maxLength(2048),
	v.check(
		(value) => URL.parse(value)?.protocol === "https:",
		"A push endpoint must be an https address",
	),
);

/** The instance's public key, which a browser needs to subscribe. */
export const pushPublicKey = base.handler(async ({ context }) => {
	await requireSession(context.headers);
	return { publicKey: (await vapidKeys()).publicKey };
});

export const subscribePush = base
	.input(
		v.object({
			endpoint,
			keys: v.object({
				p256dh: v.pipe(
					v.string(),
					v.maxLength(200),
					v.check(isP256PublicKey, "Not a P-256 public key"),
				),
				auth: v.pipe(
					v.string(),
					v.maxLength(200),
					v.check(isAuthSecret, "Not a 16-byte auth secret"),
				),
			}),
		}),
	)
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		// smelp sends to this address later, so it mustn't point inside the network.
		const refusal = await outboundRefusal(input.endpoint);
		if (refusal) throw new ORPCError("BAD_REQUEST", { message: refusal });
		await subscribe(session.userId, {
			endpoint: input.endpoint,
			...input.keys,
		});
		return { success: true };
	});

export const unsubscribePush = base
	.input(v.object({ endpoint: v.pipe(v.string(), v.maxLength(2048)) }))
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		await unsubscribe(session.userId, input.endpoint);
		return { success: true };
	});
