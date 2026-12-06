import type * as v from "valibot";
import { breakdownGadget } from "./breakdown";
import { countGadget } from "./count";
import { twoWayTableGadget } from "./two-way-table";
import type { AnyGadgetType } from "./types";
import { workItemsGadget } from "./work-items";

/**
 * Every gadget type a dashboard can hold, by the name stored in
 * dashboard_gadget.type. Adding a type is one entry here plus its renderer in
 * the web app's registry (apps/web/components/dashboard/gadgets/index.tsx).
 */
export const gadgetTypes = {
	workItems: workItemsGadget,
	count: countGadget,
	breakdown: breakdownGadget,
	twoWayTable: twoWayTableGadget,
} satisfies Record<string, AnyGadgetType>;

export type GadgetTypeName = keyof typeof gadgetTypes;

export const GADGET_TYPE_NAMES = Object.keys(gadgetTypes) as GadgetTypeName[];

export const isGadgetTypeName = (type: string): type is GadgetTypeName =>
	Object.hasOwn(gadgetTypes, type);

export type GadgetConfig<T extends GadgetTypeName> = v.InferOutput<
	(typeof gadgetTypes)[T]["config"]
>;

export type GadgetData<T extends GadgetTypeName> = Awaited<
	ReturnType<(typeof gadgetTypes)[T]["run"]>
>;

/** What dashboards.gadget.run answers: the gadget's type and its data. */
export type GadgetResult = {
	[T in GadgetTypeName]: { type: T; data: GadgetData<T> };
}[GadgetTypeName];
