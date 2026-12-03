import { Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "../ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";

type Format = "csv" | "json" | "md";

const FORMATS: { format: Format; label: string }[] = [
	{ format: "csv", label: "CSV" },
	{ format: "json", label: "JSON" },
	{ format: "md", label: "Markdown (zip)" },
];

const exportUrl = (projectId: string, format: Format) =>
	`/api/projects/${encodeURIComponent(projectId)}/export/${format}`;

const fullExportUrl = (projectId: string) =>
	`/api/projects/${encodeURIComponent(projectId)}/full-export`;

// The server sends the file as an attachment, so the browser downloads it and
// stays on the page. Shown items go as a form post: their keys can outgrow a URL.
function download(projectId: string, format: Format, keys?: string[]) {
	submit(exportUrl(projectId, format), keys);
}

function submit(action: string, keys?: string[]) {
	const form = document.createElement("form");
	form.action = action;
	form.method = keys ? "post" : "get";
	form.hidden = true;
	if (keys) {
		const input = document.createElement("input");
		input.name = "keys";
		input.value = keys.join(" ");
		form.append(input);
	}
	document.body.append(form);
	form.submit();
	form.remove();
}

export function ExportMenu({
	projectId,
	shownKeys,
	filtered,
}: {
	projectId: string;
	shownKeys: string[];
	filtered: boolean;
}) {
	const choices: { value: string; label: string; run: () => void }[] = [
		...(filtered
			? FORMATS.map(({ format, label }) => ({
					value: `shown-${format}`,
					label: `Shown items as ${label}`,
					run: () => download(projectId, format, shownKeys),
				}))
			: []),
		...FORMATS.map(({ format, label }) => ({
			value: `all-${format}`,
			label: `${filtered ? "All items" : "Work items"} as ${label}`,
			run: () => download(projectId, format),
		})),
		{
			value: "project-json",
			label: "Whole project (JSON)",
			run: () => submit(fullExportUrl(projectId)),
		},
	];
	return (
		<DropdownMenu
			onAction={(value) =>
				choices.find((choice) => choice.value === value)?.run()
			}
		>
			<DropdownMenuTrigger
				render={<Button variant="ghost" className="shrink-0" />}
			>
				<HugeiconsIcon icon={Download04Icon} />
				Export
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-48">
				<DropdownMenuGroup>
					<DropdownMenuLabel>Download</DropdownMenuLabel>
					{choices.map((choice) => (
						<DropdownMenuItem key={choice.value} value={choice.value}>
							{choice.label}
						</DropdownMenuItem>
					))}
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
