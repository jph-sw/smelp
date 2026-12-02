import { EventEmitter } from "node:events";
import { Utils } from "@smelp/db";
import type { DomainEvent, DomainEventType } from "./types";

type Handler<E extends DomainEvent = DomainEvent> = (
	event: E,
) => void | Promise<void>;

const utils = new Utils();

class EventBus {
	private emitter = new EventEmitter();
	// The guarded wrapper each handler was registered as, so off() can find it.
	private wrapped = new Map<Handler<never>, (event: DomainEvent) => void>();
	private pending = new Set<Promise<void>>();

	constructor() {
		this.emitter.setMaxListeners(50);
	}

	on<T extends DomainEventType>(
		type: T,
		handler: Handler<Extract<DomainEvent, { type: T }>>,
	) {
		this.emitter.on(type, this.guard(handler));
	}

	onAny(handler: Handler) {
		this.emitter.on("*", this.guard(handler));
	}

	// Takes "*" for a handler registered with onAny.
	off(type: DomainEventType | "*", handler: Handler<never>) {
		const listener = this.wrapped.get(handler);
		if (!listener) return;
		this.emitter.off(type, listener);
		this.wrapped.delete(handler);
	}

	emit(event: DomainEvent) {
		this.emitter.emit(event.type, event);
		this.emitter.emit("*", event);
	}

	// Resolves once every listener has finished, including listeners of events
	// those listeners emit. Tests await it instead of sleeping.
	async drain() {
		while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
	}

	// A listener that throws or rejects is logged, so it can't stop the other
	// listeners or take the process down with an unhandled rejection.
	private guard<E extends DomainEvent>(handler: Handler<E>) {
		// Registered under its own event type, so the event is always an E.
		const listener = (event: DomainEvent) => {
			try {
				const run = Promise.resolve(handler(event as E))
					.catch((error) => this.report(event, error))
					.finally(() => this.pending.delete(run));
				this.pending.add(run);
			} catch (error) {
				this.report(event, error);
			}
		};
		this.wrapped.set(handler, listener);
		return listener;
	}

	private report(event: DomainEvent, error: unknown) {
		utils.logger.error(`A ${event.type} listener failed`, error);
	}
}

export const eventBus = new EventBus();
