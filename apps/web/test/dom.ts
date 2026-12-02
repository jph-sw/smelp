import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
	throw new Error(
		"apps/web tests need the Happy DOM preload in apps/web/bunfig.toml. Run them with `bun run test` from the repo root, or `bun test` inside apps/web.",
	);
}

const testingLibrary = await import("@testing-library/react");
export const { act, cleanup, fireEvent, render, renderHook, waitFor, within } =
	testingLibrary;
export const { default: userEvent } = await import(
	"@testing-library/user-event"
);

// Testing Library binds `screen` to the body it first sees, so query the
// current one instead.
type Screen = typeof testingLibrary.screen;
export const screen = new Proxy({} as Screen, {
	get: (_, key) => Reflect.get(within(document.body), key),
});
