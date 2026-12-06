import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Release } from "#/lib/data/release";
import { cn } from "#/lib/utils";
import {
	Select,
	SelectContent,
	SelectEmpty,
	SelectInput,
	SelectItem,
	SelectItemText,
	SelectList,
	SelectTrigger,
} from "../ui/select";

/**
 * The releases a picker offers: every release that isn't archived, plus an
 * archived one the item already has, so it still shows and can be taken off.
 */
export function releaseOptions(releases: Release[], selected: string[]) {
	return releases.filter(
		(release) => release.status !== "archived" || selected.includes(release.id),
	);
}

/** The selected releases, in the project's release order. */
export function releasesOf(releases: Release[], ids: string[]) {
	return releases.filter((release) => ids.includes(release.id));
}

export function ReleaseSelect({
	label,
	value,
	releases,
	disabled,
	className,
	onChange,
}: {
	/** "Fix release" or "Affects release": names the trigger and the empty text. */
	label: string;
	value: string[];
	releases: Release[];
	disabled?: boolean;
	className?: string;
	onChange: (releaseIds: string[]) => void;
}) {
	const options = releaseOptions(releases, value);
	const selected = releasesOf(releases, value);
	const byId = new Map(options.map((release) => [release.id, release]));
	const nameOf = (id: string) => byId.get(id)?.name ?? "Deleted release";
	const summary = selected.map((release) => release.name).join(", ");

	return (
		<Select
			multiple
			modal={false}
			presentation="auto"
			disabled={disabled}
			items={options.map((release) => ({
				value: release.id,
				label: release.name,
			}))}
			value={selected.map((release) => release.id)}
			onValueChange={(next) => onChange(next)}
			itemToLabel={nameOf}
		>
			<SelectTrigger
				aria-label={`${label}: ${summary || "None"}`}
				className={cn("h-auto min-h-8 justify-start py-1", className)}
			>
				{selected.length > 0 ? (
					<span className="min-w-0 truncate">{summary}</span>
				) : (
					<span className="text-muted-foreground">
						<span className="sr-only">{label}: </span>None
					</span>
				)}
			</SelectTrigger>
			<SelectContent className="w-64 data-[presentation=sheet]:h-[70dvh] data-[presentation=sheet]:w-full">
				<div className="flex items-center gap-2 border-b px-2 pb-1">
					<HugeiconsIcon
						icon={Search01Icon}
						aria-hidden
						className="size-4 shrink-0 text-muted-foreground"
					/>
					<SelectInput
						aria-label="Search releases"
						placeholder="Search releases…"
					/>
				</div>
				<SelectEmpty>No releases found.</SelectEmpty>
				<SelectList className="pt-1">
					{(state) =>
						(state.items as { value: string }[]).map((item) => {
							const release = byId.get(item.value);
							return release ? (
								<SelectItem
									key={release.id}
									value={release.id}
									label={release.name}
								>
									<SelectItemText className="min-w-0 flex-1 truncate" />
									{release.status !== "unreleased" && (
										<span className="ml-auto shrink-0 text-xs text-muted-foreground">
											{release.status === "released" ? "Released" : "Archived"}
										</span>
									)}
								</SelectItem>
							) : null;
						})
					}
				</SelectList>
			</SelectContent>
		</Select>
	);
}
