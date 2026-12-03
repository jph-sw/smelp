import { DB, type tables, Utils } from "@smelp/db";
import { outboundRefusal } from "./outbound-address";
import { RateLimiter } from "./rate-limit";
import { generateVapidKeys, sendPush, type VapidKeys } from "./web-push";

const sql = new DB().sqlite;
const utils = new Utils();

let cachedKeys: Promise<VapidKeys> | undefined;

// Made the first time anyone needs them and kept in instance settings, so every
// browser's subscription keeps working across restarts. If two processes race,
// the first insert wins and both read it back.
export function vapidKeys() {
	cachedKeys ??= (async () => {
		const read = async () => {
			const rows = (await sql`
				SELECT key, value FROM instance_setting
				WHERE key IN ('vapidPublicKey', 'vapidPrivateKey')
			`) as { key: string; value: string }[];
			const value = (key: string) => rows.find((row) => row.key === key)?.value;
			const publicKey = value("vapidPublicKey");
			const privateKey = value("vapidPrivateKey");
			return publicKey && privateKey ? { publicKey, privateKey } : undefined;
		};
		const stored = await read();
		if (stored) return stored;
		const keys = await generateVapidKeys();
		await sql`
			INSERT INTO instance_setting (key, value)
			VALUES ('vapidPublicKey', ${keys.publicKey}), ('vapidPrivateKey', ${keys.privateKey})
			ON CONFLICT (key) DO NOTHING
		`;
		const saved = await read();
		if (!saved) throw new Error("Couldn't save the VAPID keys");
		return saved;
	})();
	cachedKeys.catch(() => {
		cachedKeys = undefined;
	});
	return cachedKeys;
}

// Push services want a way to reach whoever runs the sender. APP_URL is the
// natural one; without it there's nothing better to give.
function subject() {
	const appUrl = process.env.APP_URL?.trim();
	return appUrl?.startsWith("https://")
		? appUrl
		: "mailto:webpush@smelp.invalid";
}

export type PushSubscriptionInput = Pick<
	tables["push_subscription"],
	"endpoint" | "p256dh" | "auth"
>;

// One browser belongs to whoever subscribed it last, so signing in as someone
// else on the same browser moves its notifications over.
export async function subscribe(userId: string, input: PushSubscriptionInput) {
	const row: tables["push_subscription"] = {
		...input,
		userId,
		createdAt: Date.now(),
	};
	await sql`
		INSERT INTO push_subscription ${sql(row)}
		ON CONFLICT (endpoint) DO UPDATE SET
			userId = excluded.userId,
			p256dh = excluded.p256dh,
			auth = excluded.auth,
			createdAt = excluded.createdAt
	`;
}

export async function unsubscribe(userId: string, endpoint: string) {
	await sql`
		DELETE FROM push_subscription WHERE userId = ${userId} AND endpoint = ${endpoint}
	`;
}

/** What one push shows: a title, an optional line under it, and where a click goes. */
export type PushMessage = {
	title: string;
	body?: string;
	/** A path in the web app, like /team/browse/<issue id>. */
	url: string;
	/** Messages with the same tag replace each other on the device. */
	tag: string;
};

// At most this many pushes per person per hour. Extras are dropped quietly: the
// inbox still has them.
const pushesPerUser = new RateLimiter(60, 60 * 60 * 1000);

/**
 * Pushes each message to every browser its person has subscribed. Takes all of
 * one event's messages at once, so it costs one query however many people it
 * reaches. Never throws: a broken push service mustn't fail anything else.
 */
export async function pushTo(
	messages: { userId: string; message: PushMessage }[],
) {
	try {
		const allowed = messages.filter(
			({ userId }) => pushesPerUser.consume(userId).allowed,
		);
		if (allowed.length === 0) return;
		const subscriptions = (await sql`
			SELECT * FROM push_subscription
			WHERE userId IN ${sql([...new Set(allowed.map(({ userId }) => userId))])}
		`) as tables["push_subscription"][];
		if (subscriptions.length === 0) return;

		const keys = await vapidKeys();
		await Promise.all(
			allowed.flatMap(({ userId, message }) =>
				subscriptions
					.filter((subscription) => subscription.userId === userId)
					.map((subscription) => deliver(subscription, message, keys)),
			),
		);
	} catch (error) {
		logPushFailure(error);
	}
}

async function deliver(
	subscription: tables["push_subscription"],
	message: PushMessage,
	keys: VapidKeys,
) {
	try {
		const refusal = await outboundRefusal(subscription.endpoint);
		if (refusal) throw new Error(refusal);
		const result = await sendPush(
			subscription,
			JSON.stringify(message),
			keys,
			subject(),
		);
		if (result === "gone") {
			await sql`DELETE FROM push_subscription WHERE endpoint = ${subscription.endpoint}`;
			utils.logger.info(
				"Forgot a browser's push subscription, which its push service no longer knows",
			);
		} else if (result === "failed") {
			throw new Error("The push service refused it");
		}
	} catch (error) {
		logPushFailure(error);
	}
}

function logPushFailure(error: unknown) {
	utils.logger.error(
		`Couldn't push a notification: ${error instanceof Error ? error.message : error}`,
	);
}
