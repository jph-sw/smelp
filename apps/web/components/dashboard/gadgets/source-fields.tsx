import { useQuery } from "@tanstack/react-query";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { savedSearchesQueryOptions } from "#/lib/data/saved-search";

const SOURCES = [
	{ value: "query", label: "A search query" },
	{ value: "saved", label: "A saved search" },
];

export type GadgetSource = { query: string; savedSearchId: string | null };

export const isSourceComplete = (source: GadgetSource) =>
	source.savedSearchId !== null || source.query.trim() !== "";

/** Where a gadget's work items come from: a query or a saved search. */
export function SourceFields<T extends GadgetSource>({
	workspaceId,
	value,
	onChange,
	disabled,
	placeholder = "assignee:me is:open",
}: {
	workspaceId: string;
	value: T;
	onChange: (value: T) => void;
	disabled?: boolean;
	placeholder?: string;
}) {
	const { data: savedSearches = [] } = useQuery(
		savedSearchesQueryOptions({ workspaceId }),
	);
	const source = value.savedSearchId === null ? "query" : "saved";
	const savedItems = savedSearches.map((search) => ({
		value: search.id,
		label: search.name,
	}));
	return (
		<>
			{savedItems.length > 0 && (
				<div className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Show</span>
					<Select
						items={SOURCES}
						value={source}
						disabled={disabled}
						onValueChange={(next) =>
							onChange({
								...value,
								savedSearchId:
									next === "saved"
										? (value.savedSearchId ?? savedItems[0]?.value ?? null)
										: null,
							})
						}
					>
						<SelectTrigger aria-label="Show" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{SOURCES.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			)}
			{source === "saved" ? (
				<div className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Saved search</span>
					<Select
						items={savedItems}
						value={value.savedSearchId}
						disabled={disabled}
						onValueChange={(next) =>
							next != null && onChange({ ...value, savedSearchId: next })
						}
					>
						<SelectTrigger aria-label="Saved search" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{savedItems.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			) : (
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="gadget-query">Search query</Label>
					<Input
						id="gadget-query"
						maxLength={200}
						placeholder={placeholder}
						className="font-mono text-sm"
						disabled={disabled}
						value={value.query}
						onValueChange={(query) => onChange({ ...value, query })}
					/>
				</div>
			)}
		</>
	);
}

/** One labelled select, as the gadget forms use them. */
export function SelectField<V extends string>({
	label,
	items,
	value,
	onChange,
	disabled,
}: {
	label: string;
	items: { value: V; label: string }[];
	value: V;
	onChange: (value: V) => void;
	disabled?: boolean;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-sm font-medium">{label}</span>
			<Select
				items={items}
				value={value}
				disabled={disabled}
				onValueChange={(next) => next != null && onChange(next as V)}
			>
				<SelectTrigger aria-label={label} className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}
