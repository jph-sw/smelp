import { orpc } from "../orpc";

type Preview = Parameters<typeof orpc.linearImport.preview>[0];

export type LinearImportMapping = NonNullable<Preview["mapping"]>;

export const previewLinearImport = (input: Preview) =>
	orpc.linearImport.preview(input);

export const applyLinearImport = (
	input: Omit<Preview, "mapping"> & { mapping: LinearImportMapping },
) => orpc.linearImport.apply(input);
