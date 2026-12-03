/** One browser that shows this person's push notifications. */
export type push_subscription = {
	/** The push service's address for this browser, unique to it. */
	endpoint: string;
	userId: string;
	/** The browser's public key, base64url, which messages are encrypted to. */
	p256dh: string;
	/** The browser's shared secret, base64url. */
	auth: string;
	createdAt: number;
};
