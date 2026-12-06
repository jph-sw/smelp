import type { tables } from "@smelp/db";
import type * as v from "valibot";

/** Who a gadget runs for. Every query runs as the viewer, never the owner. */
export type GadgetContext = {
	/**
	 * null when the viewer reads a public workspace from outside it, signed in
	 * or not: they see only public projects, and "me" matches nothing. Pass it
	 * on to runIssueSearch, which handles both.
	 */
	userId: string | null;
	workspace: tables["workspace"];
	/** The viewer's calendar day, YYYY-MM-DD, for relative filters like -7d. */
	today: string;
};

export type GadgetSize = { width: number; height: number };

export type GadgetType<
	// biome-ignore lint/suspicious/noExplicitAny: each type brings its own schema
	Config extends v.GenericSchema<any, any> = v.GenericSchema<any, any>,
	Data = unknown,
> = {
	config: Config;
	defaultSize: GadgetSize;
	run: (context: GadgetContext, config: v.InferOutput<Config>) => Promise<Data>;
};

// Keeps each type's config and data types when it goes into the registry.
// biome-ignore lint/suspicious/noExplicitAny: each type brings its own schema
export const defineGadget = <Config extends v.GenericSchema<any, any>, Data>(
	type: GadgetType<Config, Data>,
) => type;

/** Any registered type, whatever its config and data. */
export type AnyGadgetType = {
	// biome-ignore lint/suspicious/noExplicitAny: each type brings its own schema
	config: v.GenericSchema<any, any>;
	defaultSize: GadgetSize;
	run: (context: GadgetContext, config: never) => Promise<unknown>;
};
