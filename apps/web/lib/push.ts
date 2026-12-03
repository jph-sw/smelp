import { orpc } from "./orpc";

// Browsers allow push only on HTTPS (or localhost) with a service worker.
export const pushSupported = () =>
	typeof window !== "undefined" &&
	window.isSecureContext &&
	"serviceWorker" in navigator &&
	"PushManager" in window &&
	"Notification" in window;

async function registration() {
	return navigator.serviceWorker.getRegistration("/");
}

/** This browser's subscription, if push is on here. */
export async function currentPushSubscription() {
	if (!pushSupported()) return null;
	return (await (await registration())?.pushManager.getSubscription()) ?? null;
}

function sendToServer(subscription: PushSubscription) {
	const { endpoint, keys } = subscription.toJSON();
	return orpc.auth.subscribePush({
		endpoint: endpoint ?? "",
		keys: { p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" },
	});
}

/** Asks for permission, subscribes this browser and tells smelp about it. */
export async function enablePush() {
	if ((await Notification.requestPermission()) !== "granted") {
		throw new Error(
			"Your browser blocked notifications for this site. Allow them in its site settings, then try again.",
		);
	}
	await navigator.serviceWorker.register("/sw.js", { scope: "/" });
	const ready = await navigator.serviceWorker.ready;
	const { publicKey } = await orpc.auth.pushPublicKey();
	const existing = await ready.pushManager.getSubscription();
	// A subscription made with another key (say, before a restore) can't be reused.
	const sameKey =
		existing?.options.applicationServerKey &&
		btoa(
			String.fromCharCode(
				...new Uint8Array(existing.options.applicationServerKey),
			),
		)
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "") === publicKey;
	if (existing && !sameKey) await existing.unsubscribe();
	const subscription =
		existing && sameKey
			? existing
			: await ready.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: publicKey,
				});
	await sendToServer(subscription);
	return subscription;
}

/** Stops push on this browser, for smelp and for the browser. */
export async function disablePush() {
	const subscription = await currentPushSubscription();
	if (!subscription) return;
	await orpc.auth.unsubscribePush({ endpoint: subscription.endpoint });
	await subscription.unsubscribe();
}

/**
 * Makes sure smelp still knows this browser's subscription, which it forgets
 * when the push service rejects it or someone else signs in here.
 */
export async function resyncPush() {
	const subscription = await currentPushSubscription();
	if (subscription) await sendToServer(subscription);
	return subscription;
}
