import { os } from "@orpc/server";
import type { ResponseHeadersPluginContext } from "@orpc/server/plugins";

export const base = os.$context<
	{
		headers: Headers;
		ip: string;
		/**
		 * Lets issue.create put the item in a state without the fields the state
		 * requires. Only server code sets it, for an item made on someone's behalf
		 * with no way to give those fields, like an accepted intake report.
		 */
		skipRequiredFields?: boolean;
	} & ResponseHeadersPluginContext
>();
