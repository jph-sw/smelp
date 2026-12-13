import {
	Autocomplete,
	AutocompleteContent,
	AutocompleteInput,
	AutocompleteItem,
	AutocompleteList,
} from "@ui-sdk/react/autocomplete";
import { useId } from "react";
import { searchTokenSuggestions, searchTokens } from "#/lib/search-tokens";
import { cn } from "#/lib/utils";
import { useIssueTypes } from "../../issue/issue-type-icon";

const TOKEN_CLASS = {
	filter: "bg-sky-500/15 text-sky-800 dark:text-sky-300",
	unknown: "bg-destructive/10 text-destructive",
	operator: "text-muted-foreground",
	text: "border text-foreground",
} as const;

export function QueryInput({
	value,
	onChange,
	members,
	projectId,
}: {
	value: string;
	onChange: (value: string) => void;
	members: string[];
	projectId: string;
}) {
	const types = useIssueTypes(projectId).map((type) => type.name);
	const suggestions = searchTokenSuggestions(value, {
		members,
		projects: [],
		types,
	});
	const tokens = searchTokens(value);
	const hintId = useId();
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<Autocomplete
				value={value}
				onValueChange={(next) => onChange(next)}
				filter={false}
			>
				<AutocompleteInput
					aria-label="Search the item must match"
					aria-describedby={hintId}
					placeholder="type:bug priority:urgent"
					maxLength={200}
					spellCheck={false}
					autoComplete="off"
					className="h-8 w-full font-mono text-sm"
				/>
				<AutocompleteContent className="w-(--anchor-width)">
					<AutocompleteList className="max-h-60 overflow-y-auto">
						{suggestions.map((suggestion) => (
							<AutocompleteItem
								key={suggestion.token}
								value={suggestion.text}
								label={suggestion.text}
								className="font-mono text-sm"
							>
								{suggestion.token}
							</AutocompleteItem>
						))}
					</AutocompleteList>
				</AutocompleteContent>
			</Autocomplete>
			{tokens.length > 0 ? (
				<ul aria-label="How the search reads" className="flex flex-wrap gap-1">
					{tokens.map((token, index) => (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: tokens have no id
							key={`${index}:${token.text}`}
							title={
								token.kind === "unknown"
									? "Not a filter the search knows"
									: undefined
							}
							className={cn(
								"rounded px-1.5 py-0.5 font-mono text-xs [overflow-wrap:anywhere]",
								TOKEN_CLASS[token.kind],
							)}
						>
							{token.text}
						</li>
					))}
				</ul>
			) : null}
			<p id={hintId} className="text-xs text-muted-foreground">
				The same filters as search, like assignee:none or label:bug. Empty
				matches every item.
			</p>
		</div>
	);
}
