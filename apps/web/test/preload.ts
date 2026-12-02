import { afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

declare global {
	var __UI_SDK_STRICT__: boolean | undefined;
}

// One window for the whole run, registered before any test file loads: ui-sdk
// binds its shortcuts to the document it first sees, so a later window would
// never hear a key press. Only apps/web runs with this preload; the API tests
// run in their own process and keep Bun's fetch.
GlobalRegistrator.register({ url: "http://localhost:3000/" });
globalThis.__UI_SDK_STRICT__ = true;
HTMLElement.prototype.showPopover = () => {};
HTMLElement.prototype.hidePopover = () => {};
Element.prototype.getAnimations = () => [];
Element.prototype.scrollIntoView = () => {};
Element.prototype.checkVisibility = () => true;
// Happy DOM has no EventSource. The app's live stream stays quiet in tests.
globalThis.EventSource ??= class {
	onopen = null;
	onerror = null;
	addEventListener() {}
	close() {}
} as unknown as typeof EventSource;

// Happy DOM's storage getters are read-only, and some tests swap in a fake.
const storages = [localStorage, sessionStorage];
for (const [key, value] of Object.entries({ localStorage, sessionStorage })) {
	Object.defineProperty(globalThis, key, {
		value,
		writable: true,
		configurable: true,
	});
}

const { cleanup } = await import("@testing-library/react");
const { toast } = await import("@ui-sdk/react/toast");

afterEach(() => {
	cleanup();
	// The app's toasts share one module-level queue, which outlives a render.
	toast.dismiss();
	document.body.replaceChildren();
	for (const storage of storages) storage.clear();
	history.replaceState(null, "", "/");
});
