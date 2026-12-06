import type { CustomFieldType } from "@smelp/db";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export type CustomField = Awaited<
	ReturnType<typeof orpc.customFields.find>
>[number];

export const CUSTOM_FIELD_TYPE_ITEMS: {
	label: string;
	value: CustomFieldType;
}[] = [
	{ label: "Text", value: "text" },
	{ label: "Number", value: "number" },
	{ label: "Date", value: "date" },
	{ label: "Single select", value: "select" },
	{ label: "Multi select", value: "multi_select" },
	{ label: "Person", value: "person" },
	{ label: "URL", value: "url" },
	{ label: "Checkbox", value: "checkbox" },
];

export const customFieldTypeLabel = (type: CustomFieldType) =>
	CUSTOM_FIELD_TYPE_ITEMS.find((item) => item.value === type)?.label ?? type;

export const hasOptions = (type: CustomFieldType) =>
	type === "select" || type === "multi_select";

export const customFieldsQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["custom-fields", projectId],
		queryFn: () => orpc.customFields.find({ projectId }),
	});

export const createCustomField = (input: {
	projectId: string;
	name: string;
	type: CustomFieldType;
	options?: string[];
}) => orpc.customFields.create(input);

export const updateCustomField = (input: {
	id: string;
	name?: string;
	options?: { id?: string; name: string }[];
}) => orpc.customFields.update(input);

export const reorderCustomFields = (input: {
	projectId: string;
	fieldIds: string[];
}) => orpc.customFields.reorder(input);

export const deleteCustomField = (input: { id: string }) =>
	orpc.customFields.delete(input);

export const invalidateCustomFields = (
	queryClient: QueryClient,
	projectId: string,
) => queryClient.invalidateQueries({ queryKey: ["custom-fields", projectId] });
