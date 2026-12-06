import type { GadgetConfig, GadgetData, GadgetTypeName } from "@smelp/api";
import type { ComponentType } from "react";

export type GadgetConfigFormProps<T extends GadgetTypeName> = {
	workspaceId: string;
	value: GadgetConfig<T>;
	onChange: (value: GadgetConfig<T>) => void;
	disabled?: boolean;
};

export type GadgetViewProps<T extends GadgetTypeName> = {
	workspaceId: string;
	config: GadgetConfig<T>;
	data: GadgetData<T>;
};

/** How the web app offers, sets up and draws one gadget type. */
export type GadgetDefinition<T extends GadgetTypeName> = {
	/** The type's name in the Add gadget dialog. */
	label: string;
	description: string;
	/** The title a new gadget of this type starts with. */
	defaultTitle: string;
	defaultConfig: () => GadgetConfig<T>;
	/** Whether the settings can be saved yet. The API checks them again. */
	isComplete: (config: GadgetConfig<T>) => boolean;
	ConfigForm: ComponentType<GadgetConfigFormProps<T>>;
	View: ComponentType<GadgetViewProps<T>>;
};
