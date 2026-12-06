import type { GadgetTypeName } from "@smelp/api";
import { activityGadget } from "./activity";
import { breakdownGadget } from "./breakdown";
import { countGadget } from "./count";
import { createdCompletedGadget } from "./created-completed";
import { cycleGadget } from "./cycle";
import { myWorkGadget } from "./my-work";
import { twoWayTableGadget } from "./two-way-table";
import type { GadgetDefinition } from "./types";
import { velocityGadget } from "./velocity";
import { workItemsGadget } from "./work-items";

/**
 * Every gadget type the dashboard offers, by the API's type name. The API's
 * registry (apps/api/src/lib/gadgets/index.ts) lists the same names, and this
 * map must cover each of them or typechecking fails.
 */
export const gadgetDefinitions: {
	[T in GadgetTypeName]: GadgetDefinition<T>;
} = {
	workItems: workItemsGadget,
	createdCompleted: createdCompletedGadget,
	cycle: cycleGadget,
	velocity: velocityGadget,
	activity: activityGadget,
	myWork: myWorkGadget,
	count: countGadget,
	breakdown: breakdownGadget,
	twoWayTable: twoWayTableGadget,
};

export const GADGET_TYPES = Object.keys(gadgetDefinitions) as GadgetTypeName[];

export const gadgetDefinition = <T extends GadgetTypeName>(type: T) =>
	gadgetDefinitions[type] as GadgetDefinition<T>;
