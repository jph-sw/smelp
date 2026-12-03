import { expect, spyOn, test } from "bun:test";
import { Utils } from "@smelp/db";
import { eventBus } from "../lib/bus";
import type { DomainEvent } from "../lib/types";

const Logger = Object.getPrototypeOf(new Utils().logger);

const event: DomainEvent = {
	type: "workspace.created",
	// No workspace, so the activity log subscriber leaves it alone.
	workspaceId: "",
	actorId: "someone",
	entityId: "",
	payload: { name: "Bus test" },
};

test("a failing listener is logged and doesn't stop the others", async () => {
	const error = spyOn(Logger, "error").mockImplementation(() => undefined);
	const seen: string[] = [];
	const throws = () => {
		throw new Error("sync");
	};
	const rejects = async () => {
		throw new Error("async");
	};
	const records = () => {
		seen.push("on");
	};
	const recordsAny = () => {
		seen.push("any");
	};
	eventBus.on("workspace.created", throws);
	eventBus.on("workspace.created", rejects);
	eventBus.on("workspace.created", records);
	eventBus.onAny(recordsAny);

	try {
		eventBus.emit(event);
		await eventBus.drain();

		expect(seen).toEqual(["on", "any"]);
		expect(error).toHaveBeenCalledTimes(2);
	} finally {
		error.mockRestore();
		eventBus.off("workspace.created", throws);
		eventBus.off("workspace.created", rejects);
		eventBus.off("workspace.created", records);
		eventBus.off("*", recordsAny);
	}
});

test("off removes a listener", () => {
	const seen: string[] = [];
	const records = () => {
		seen.push("any");
	};
	eventBus.onAny(records);
	eventBus.off("*", records);

	eventBus.emit(event);

	expect(seen).toEqual([]);
});

test("drain waits for slow listeners and the events they emit", async () => {
	const seen: string[] = [];
	const slow = async () => {
		await Bun.sleep(20);
		seen.push("slow");
		eventBus.emit({
			...event,
			type: "workspace.deleted",
			payload: { name: "Acme", memberIds: [] },
		});
	};
	const follow = async () => {
		await Bun.sleep(20);
		seen.push("follow");
	};
	eventBus.on("workspace.created", slow);
	eventBus.on("workspace.deleted", follow);

	try {
		eventBus.emit(event);
		await eventBus.drain();

		expect(seen).toEqual(["slow", "follow"]);
	} finally {
		eventBus.off("workspace.created", slow);
		eventBus.off("workspace.deleted", follow);
	}
});
