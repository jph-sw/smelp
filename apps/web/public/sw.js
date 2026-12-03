// Shows smelp's push notifications and opens the item when one is clicked. It
// has no fetch handler, so it never changes how the app itself loads.

self.addEventListener("activate", (event) => {
	// Take over open tabs straight away, so a click can reuse one of them.
	event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
	let message = {};
	try {
		message = event.data?.json() ?? {};
	} catch {}
	event.waitUntil(
		self.registration.showNotification(message.title || "smelp", {
			body: message.body,
			tag: message.tag,
			icon: "/favicon.svg",
			data: { url: message.url || "/" },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const url = new URL(
		event.notification.data?.url || "/",
		self.location.origin,
	);
	// Only ever opens a page of this smelp.
	if (url.origin !== self.location.origin) return;
	event.waitUntil(
		(async () => {
			const tabs = await self.clients.matchAll({ type: "window" });
			for (const tab of tabs) {
				try {
					const opened = await tab.navigate(url.href);
					if (opened) return opened.focus();
				} catch {}
			}
			return self.clients.openWindow(url.href);
		})(),
	);
});
