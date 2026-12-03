// The Web Push protocol (RFC 8030) with VAPID (RFC 8292) and message encryption
// (RFC 8291), on Web Crypto alone.

const encoder = new TextEncoder();
const base64url = (bytes: ArrayBuffer | Uint8Array | string) =>
	Buffer.from(
		typeof bytes === "string" ? encoder.encode(bytes) : new Uint8Array(bytes),
	).toString("base64url");
const fromBase64url = (text: string) =>
	new Uint8Array(Buffer.from(text, "base64url"));

/** An instance's VAPID key pair: the raw P-256 public key and the private scalar, base64url. */
export type VapidKeys = { publicKey: string; privateKey: string };

export async function generateVapidKeys(): Promise<VapidKeys> {
	const pair = await crypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve: "P-256" },
		true,
		["sign", "verify"],
	);
	const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
	if (!d) throw new Error("Couldn't export the VAPID private key");
	return {
		publicKey: base64url(await crypto.subtle.exportKey("raw", pair.publicKey)),
		privateKey: d,
	};
}

/** Whether text is an uncompressed P-256 public key, as browsers give p256dh. */
export const isP256PublicKey = (text: string) => {
	const bytes = fromBase64url(text);
	return bytes.length === 65 && bytes[0] === 4;
};
/** Whether text is a 16-byte auth secret. */
export const isAuthSecret = (text: string) => fromBase64url(text).length === 16;

function privateJwk(publicKey: string, privateKey: string) {
	const point = fromBase64url(publicKey);
	return {
		kty: "EC",
		crv: "P-256",
		x: base64url(point.slice(1, 33)),
		y: base64url(point.slice(33, 65)),
		d: privateKey,
	};
}

// Tells the push service who is sending, so only this instance can push to the
// subscriptions made with its public key.
async function vapidAuthorization(
	endpoint: string,
	keys: VapidKeys,
	subject: string,
) {
	const key = await crypto.subtle.importKey(
		"jwk",
		privateJwk(keys.publicKey, keys.privateKey),
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["sign"],
	);
	const header = base64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
	const claims = base64url(
		JSON.stringify({
			aud: new URL(endpoint).origin,
			exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
			sub: subject,
		}),
	);
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		key,
		encoder.encode(`${header}.${claims}`),
	);
	return `vapid t=${header}.${claims}.${base64url(signature)}, k=${keys.publicKey}`;
}

async function hkdf(
	salt: Uint8Array<ArrayBuffer>,
	secret: Uint8Array<ArrayBuffer> | ArrayBuffer,
	info: Uint8Array<ArrayBuffer>,
	bytes: number,
) {
	const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, [
		"deriveBits",
	]);
	return new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: "HKDF", hash: "SHA-256", salt, info },
			key,
			bytes * 8,
		),
	);
}

const ECDH = { name: "ECDH", namedCurve: "P-256" };

// A fresh key pair for every message, as RFC 8291 requires.
async function senderKeys() {
	const pair = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
	return {
		privateKey: pair.privateKey,
		publicKey: new Uint8Array(
			await crypto.subtle.exportKey("raw", pair.publicKey),
		),
	};
}

/** The browser's keys from its push subscription. */
export type BrowserKeys = { p256dh: string; auth: string };

/**
 * The aes128gcm body for one message to one browser. Tests pass the salt and the
 * sender's key pair to compare against RFC 8291's worked example.
 */
export async function encrypt(
	plaintext: string,
	browser: BrowserKeys,
	fixed?: {
		salt: Uint8Array<ArrayBuffer>;
		publicKey: string;
		privateKey: string;
	},
) {
	const browserPublic = fromBase64url(browser.p256dh);
	const sender = fixed
		? {
				privateKey: await crypto.subtle.importKey(
					"jwk",
					privateJwk(fixed.publicKey, fixed.privateKey),
					ECDH,
					false,
					["deriveBits"],
				),
				publicKey: fromBase64url(fixed.publicKey),
			}
		: await senderKeys();

	const sharedSecret = await crypto.subtle.deriveBits(
		{
			name: "ECDH",
			public: await crypto.subtle.importKey(
				"raw",
				browserPublic,
				ECDH,
				false,
				[],
			),
		},
		sender.privateKey,
		256,
	);
	const inputKey = await hkdf(
		fromBase64url(browser.auth),
		sharedSecret,
		new Uint8Array([
			...encoder.encode("WebPush: info\0"),
			...browserPublic,
			...sender.publicKey,
		]),
		32,
	);
	const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
	const contentKey = await hkdf(
		salt,
		inputKey,
		encoder.encode("Content-Encoding: aes128gcm\0"),
		16,
	);
	const nonce = await hkdf(
		salt,
		inputKey,
		encoder.encode("Content-Encoding: nonce\0"),
		12,
	);

	// One record, so the delimiter is 2 and there's no padding.
	const record = new Uint8Array([...encoder.encode(plaintext), 2]);
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv: nonce },
		await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, [
			"encrypt",
		]),
		record,
	);

	const header = new Uint8Array(16 + 4 + 1 + sender.publicKey.length);
	header.set(salt, 0);
	new DataView(header.buffer).setUint32(16, 4096);
	header[20] = sender.publicKey.length;
	header.set(sender.publicKey, 21);
	return new Uint8Array([...header, ...new Uint8Array(ciphertext)]);
}

export type PushResult = "sent" | "gone" | "failed";

/**
 * Sends one message. "gone" means the push service no longer knows the
 * subscription (404 or 410), so it should be deleted.
 */
export async function sendPush(
	subscription: BrowserKeys & { endpoint: string },
	payload: string,
	keys: VapidKeys,
	subject: string,
): Promise<PushResult> {
	const response = await fetch(subscription.endpoint, {
		method: "POST",
		headers: {
			Authorization: await vapidAuthorization(
				subscription.endpoint,
				keys,
				subject,
			),
			"Content-Encoding": "aes128gcm",
			"Content-Type": "application/octet-stream",
			// A day: a notification older than that isn't worth showing.
			TTL: "86400",
		},
		body: await encrypt(payload, subscription),
		redirect: "manual",
		signal: AbortSignal.timeout(10_000),
	});
	await response.body?.cancel();
	if (response.status === 404 || response.status === 410) return "gone";
	return response.ok ? "sent" : "failed";
}
