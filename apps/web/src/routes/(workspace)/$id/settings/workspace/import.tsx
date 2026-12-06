import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Spinner } from "#/components/ui/spinner";
import { Switch } from "#/components/ui/switch";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	applyGithubImport,
	fetchGithubImport,
	type GithubProgress,
	previewGithubImport,
} from "#/lib/data/github-import";
import {
	applyGitlabImport,
	fetchGitlabImport,
	type GitlabProgress,
	previewGitlabImport,
} from "#/lib/data/gitlab-import";
import {
	applyJiraImport,
	type FieldChoice,
	type JiraDryRun,
	type JiraImportMapping,
	type JiraImportResult,
	previewJiraImport,
	type StateTarget,
} from "#/lib/data/jira-import";
import {
	applyLinearImport,
	previewLinearImport,
} from "#/lib/data/linear-import";
import { toastError } from "#/lib/errors";
import { useWorkspaceAccess } from "#/lib/workspace-viewer";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/workspace/import",
)({
	component: RouteComponent,
});

const MAX_FILE_BYTES = 10 * 1024 * 1024;

const TARGET_ITEMS: { label: string; value: StateTarget }[] = [
	{ label: "Backlog", value: "backlog" },
	{ label: "Todo", value: "todo" },
	{ label: "In Progress", value: "in_progress" },
	{ label: "Done", value: "done" },
	{ label: "Cancelled", value: "cancelled" },
];
const ACCESS_ITEMS = [
	{ label: "Private", value: "private" },
	{ label: "Public", value: "public" },
];
const NO_USER = "__none__";

const FIELD_CHOICES: { label: string; value: FieldChoice }[] = [
	{ label: "Skip", value: "skip" },
	{ label: "Text", value: "text" },
	{ label: "Number", value: "number" },
	{ label: "Date", value: "date" },
	{ label: "Select", value: "select" },
	{ label: "Multi select", value: "multi_select" },
	{ label: "Person", value: "person" },
	{ label: "Link", value: "url" },
];
const fieldChoiceLabel = (choice: FieldChoice) =>
	FIELD_CHOICES.find((item) => item.value === choice)?.label ?? choice;

type ProjectEdit = {
	include: boolean;
	id: string;
	name: string;
	access: "public" | "private";
};

type SprintEdit = { include: boolean; startDate: string; endDate: string };

type Source = "jira" | "github" | "gitlab" | "linear";
type CsvSource = Exclude<Source, "github" | "gitlab">;
type ApiSource = Extract<Source, "github" | "gitlab">;
const SOURCE_NAMES: Record<Source, string> = {
	jira: "Jira",
	github: "GitHub",
	gitlab: "GitLab",
	linear: "Linear",
};

function progressText(
	progress: GithubProgress | GitlabProgress,
	source: ApiSource,
) {
	if (progress.waitingUntil !== null) {
		const seconds = Math.max(
			1,
			Math.round((progress.waitingUntil - Date.now()) / 1000),
		);
		return `${SOURCE_NAMES[source]}'s rate limit was reached. Waiting ${seconds} seconds…`;
	}
	if (progress.phase === "repository") return "Opening the repository…";
	if (progress.phase === "project") return "Opening the project…";
	if (progress.phase === "issues") return `Read ${progress.issues} issues…`;
	if (progress.phase === "comments") {
		return `Read ${progress.issues} issues and ${progress.comments} comments…`;
	}
	return `Read ${progress.issues} issues and ${progress.comments} comments. Matching people…`;
}

const ID_PROBLEMS: Record<string, string> = {
	invalid: "Use 2 to 5 letters or digits, starting with a letter.",
	taken: "This id is already in use. Choose another.",
	imported: "Already imported into this workspace. Leave it out.",
	duplicate: "Chosen for more than one project.",
};

function changedFrom<T>(now: Record<string, T>, base: Record<string, T>) {
	return Object.fromEntries(
		Object.entries(now).filter(([key, value]) => base[key] !== value),
	);
}

function seedFrom(next: JiraDryRun) {
	return {
		p: Object.fromEntries(
			next.projects.map((project) => [
				project.sourceKey,
				{
					include: project.include,
					id: project.id,
					name: project.name,
					access: project.access,
				},
			]),
		) as Record<string, ProjectEdit>,
		s: Object.fromEntries(
			next.statuses.map((status) => [status.name, status.target]),
		) as Record<string, StateTarget>,
		u: Object.fromEntries(
			next.users.map((user) => [user.key, user.userId]),
		) as Record<string, string | null>,
		t: Object.fromEntries(
			next.sprints.map((sprint) => [
				sprint.name,
				{
					include: sprint.startDate !== null,
					startDate: sprint.startDate ?? "",
					endDate: sprint.endDate ?? "",
				},
			]),
		) as Record<string, SprintEdit>,
		f: Object.fromEntries(
			next.customFields.map((field) => [field.name, field.choice]),
		) as Record<string, FieldChoice>,
	};
}

function SectionTitle({ children }: { children: React.ReactNode }) {
	return (
		<h3 className="text-xs font-medium text-muted-foreground">{children}</h3>
	);
}

function RouteComponent() {
	usePageTitle("Import");
	const { id: workspaceId } = Route.useParams();
	const queryClient = useQueryClient();
	const { canManage } = useWorkspaceAccess();
	const fileInput = useRef<HTMLInputElement>(null);
	const linearInput = useRef<HTMLInputElement>(null);

	const [source, setSource] = useState<Source>("jira");
	const [csv, setCsv] = useState<string | null>(null);
	const [repo, setRepo] = useState("");
	const [token, setToken] = useState("");
	const [snapshotId, setSnapshotId] = useState<string | null>(null);
	const [gitlabUrl, setGitlabUrl] = useState("");
	const [gitlabProject, setGitlabProject] = useState("");
	const [gitlabToken, setGitlabToken] = useState("");
	const [progress, setProgress] = useState<{
		source: ApiSource;
		progress: GithubProgress | GitlabProgress;
	} | null>(null);
	const [reading, setReading] = useState<ApiSource | null>(null);
	const [fileName, setFileName] = useState("");
	const [baseUrl, setBaseUrl] = useState("");
	const [plan, setPlan] = useState<JiraDryRun | null>(null);
	const [checked, setChecked] = useState("");
	const [projects, setProjects] = useState<Record<string, ProjectEdit>>({});
	const [statuses, setStatuses] = useState<Record<string, StateTarget>>({});
	const [users, setUsers] = useState<Record<string, string | null>>({});
	const [sprints, setSprints] = useState<Record<string, SprintEdit>>({});
	const [fields, setFields] = useState<Record<string, FieldChoice>>({});
	// What the server chose on its own, so only the importer's changes are sent back.
	const [baseline, setBaseline] = useState<{
		s: Record<string, StateTarget>;
		u: Record<string, string | null>;
		f: Record<string, FieldChoice>;
	}>({ s: {}, u: {}, f: {} });
	const [isWorking, setIsWorking] = useState(false);
	const [result, setResult] = useState<JiraImportResult | null>(null);

	if (!canManage) {
		return (
			<p className="text-sm text-muted-foreground">
				Only workspace admins can import data.
			</p>
		);
	}

	const buildMapping = (
		p = projects,
		s = statuses,
		u = users,
		t = sprints,
		f = fields,
		base = baseline,
	): JiraImportMapping => ({
		projects: p,
		// Only what the importer changed: the rest is the server's own default.
		statuses: changedFrom(s, base.s),
		users: changedFrom(u, base.u),
		customFields: changedFrom(f, base.f),
		sprints: Object.fromEntries(
			Object.entries(t).flatMap(([name, { include, startDate, endDate }]) =>
				include ? [[name, { startDate, endDate }]] : [],
			),
		),
		...(source === "jira" && baseUrl.trim()
			? { jiraBaseUrl: baseUrl.trim() }
			: {}),
	});
	const sourceName = SOURCE_NAMES[source];
	const mappingKey = JSON.stringify(buildMapping());
	const isStale = plan !== null && mappingKey !== checked;

	// Takes a new dry run in. On a re-check the importer's choices stay, and only
	// what is new (say, a status of a project they just switched on) is filled in.
	const absorb = (next: JiraDryRun, keepEdits: boolean) => {
		const fresh = seedFrom(next);
		const p = keepEdits ? { ...fresh.p, ...projects } : fresh.p;
		const s = keepEdits ? { ...fresh.s, ...statuses } : fresh.s;
		const u = keepEdits ? { ...fresh.u, ...users } : fresh.u;
		const t = keepEdits ? { ...fresh.t, ...sprints } : fresh.t;
		const f = keepEdits ? { ...fresh.f, ...fields } : fresh.f;
		const base = keepEdits
			? {
					s: { ...fresh.s, ...baseline.s },
					u: { ...fresh.u, ...baseline.u },
					f: { ...fresh.f, ...baseline.f },
				}
			: { s: fresh.s, u: fresh.u, f: fresh.f };
		setPlan(next);
		setProjects(p);
		setStatuses(s);
		setUsers(u);
		setSprints(t);
		setFields(f);
		setBaseline(base);
		setChecked(JSON.stringify(buildMapping(p, s, u, t, f, base)));
	};

	const check = async () => {
		setIsWorking(true);
		try {
			if (source === "github" && snapshotId !== null) {
				const { jiraBaseUrl: _, ...mapping } = buildMapping();
				absorb(
					await previewGithubImport({ workspaceId, snapshotId, mapping }),
					true,
				);
			} else if (source === "gitlab" && snapshotId !== null) {
				const { jiraBaseUrl: _, ...mapping } = buildMapping();
				absorb(
					await previewGitlabImport({ workspaceId, snapshotId, mapping }),
					true,
				);
			} else if (source === "linear" && csv !== null) {
				const { jiraBaseUrl: _, ...mapping } = buildMapping();
				absorb(await previewLinearImport({ workspaceId, csv, mapping }), true);
			} else if (csv !== null) {
				absorb(
					await previewJiraImport({
						workspaceId,
						csv,
						mapping: buildMapping(),
					}),
					true,
				);
			}
		} catch (e) {
			toastError(e);
		} finally {
			setIsWorking(false);
		}
	};

	const onFile = async (file: File | undefined, kind: CsvSource) => {
		if (!file) return;
		if (file.size > MAX_FILE_BYTES) {
			toastError(
				new Error("too big"),
				"That file is too large. The limit is 10 MB.",
			);
			return;
		}
		setIsWorking(true);
		try {
			const text = await file.text();
			// Linear's first preview has no mapping, so its cycles keep the export's dates.
			const next =
				kind === "linear"
					? await previewLinearImport({ workspaceId, csv: text })
					: await previewJiraImport({
							workspaceId,
							csv: text,
							...(baseUrl.trim()
								? { mapping: { jiraBaseUrl: baseUrl.trim() } }
								: {}),
						});
			setSource(kind);
			setCsv(text);
			setFileName(file.name);
			absorb(next, false);
		} catch (e) {
			setCsv(null);
			setPlan(null);
			toastError(e);
		} finally {
			setIsWorking(false);
			if (fileInput.current) fileInput.current.value = "";
			if (linearInput.current) linearInput.current.value = "";
		}
	};

	const readApi = async (kind: ApiSource) => {
		setIsWorking(true);
		setReading(kind);
		setProgress(null);
		const report = (next: GithubProgress | GitlabProgress) =>
			setProgress({ source: kind, progress: next });
		try {
			const next =
				kind === "github"
					? await fetchGithubImport(
							{
								workspaceId,
								repo: repo.trim(),
								...(token.trim() ? { token: token.trim() } : {}),
							},
							report,
						)
					: await fetchGitlabImport(
							{
								workspaceId,
								project: gitlabProject.trim(),
								...(gitlabUrl.trim() ? { baseUrl: gitlabUrl.trim() } : {}),
								...(gitlabToken.trim() ? { token: gitlabToken.trim() } : {}),
							},
							report,
						);
			// The token was only needed to read the source.
			setToken("");
			setGitlabToken("");
			setSource(kind);
			setSnapshotId(next.snapshotId);
			setFileName(kind === "github" ? repo.trim() : gitlabProject.trim());
			absorb(next.dryRun, false);
		} catch (e) {
			toastError(e);
		} finally {
			setIsWorking(false);
			setReading(null);
			setProgress(null);
		}
	};

	const reset = () => {
		setSnapshotId(null);
		setCsv(null);
		setPlan(null);
		setResult(null);
		setFileName("");
		setChecked("");
	};

	const runImport = async () => {
		setIsWorking(true);
		try {
			const { jiraBaseUrl: _, ...mapping } = buildMapping();
			const done =
				source === "github" && snapshotId !== null
					? await applyGithubImport({ workspaceId, snapshotId, mapping })
					: source === "gitlab" && snapshotId !== null
						? await applyGitlabImport({ workspaceId, snapshotId, mapping })
						: source === "linear" && csv !== null
							? await applyLinearImport({ workspaceId, csv, mapping })
							: csv !== null
								? await applyJiraImport({
										workspaceId,
										csv,
										mapping: buildMapping(),
									})
								: null;
			if (!done) return;
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["projects", workspaceId] }),
				queryClient.invalidateQueries({ queryKey: ["project-members"] }),
				queryClient.invalidateQueries({ queryKey: ["issues"] }),
				queryClient.invalidateQueries({
					queryKey: ["workspace-activity", workspaceId],
				}),
			]);
			setResult(done);
			setCsv(null);
			setSnapshotId(null);
			setPlan(null);
		} catch (e) {
			toastError(e);
		} finally {
			setIsWorking(false);
		}
	};

	if (result) {
		return (
			<div className="flex flex-col gap-4">
				<Alert>
					<AlertTitle>Import finished</AlertTitle>
					<AlertDescription>
						{result.totals.projects} project(s), {result.totals.workItems} work
						items, {result.totals.cycles} cycle(s), {result.totals.comments}{" "}
						comments and {result.totals.relations} relations were created. The
						projects are private unless you chose otherwise, and only the
						importer and the people matched to {sourceName} users are members.
					</AlertDescription>
				</Alert>
				<div className="flex flex-col gap-1">
					{result.projects.map((project) => (
						<Link
							key={project.id}
							to="/$id/projects/$projectId"
							params={{ id: workspaceId, projectId: project.id }}
							className="flex items-center justify-between rounded-md px-2 py-2 text-sm hover:bg-muted"
						>
							<span className="font-medium [overflow-wrap:anywhere]">
								{project.name}
							</span>
							<span className="text-xs text-muted-foreground">
								{project.id} · {project.workItems} work items
							</span>
						</Link>
					))}
				</div>
				{result.warnings.length > 0 && (
					<ul className="list-disc pl-5 text-xs text-muted-foreground">
						{result.warnings.map((warning) => (
							<li key={warning}>{warning}</li>
						))}
					</ul>
				)}
				<Button variant="outline" className="self-start" onClick={reset}>
					Start another import
				</Button>
			</div>
		);
	}

	if (!plan) {
		return (
			<div className="flex max-w-xl flex-col gap-10">
				<section className="flex flex-col gap-4">
					<div>
						<h2 className="text-sm font-semibold">Import from GitHub</h2>
						<p className="text-xs/relaxed text-muted-foreground">
							Read a repository's issues through the GitHub API. Issues,
							comments, labels and assignees come across, open and closed become
							states, and milestones become modules. Pull requests and
							attachments don't. You'll see exactly what will be created before
							anything is saved.
						</p>
					</div>
					<label className="flex flex-col gap-1 text-xs font-medium">
						Repository
						<Input
							value={repo}
							onValueChange={(value) => setRepo(value)}
							placeholder="owner/name"
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium">
						Access token
						<Input
							type="password"
							autoComplete="off"
							value={token}
							onValueChange={(value) => setToken(value)}
							placeholder="github_pat_…"
						/>
						<span className="font-normal text-muted-foreground">
							A fine-grained token with read access to the repository's issues.
							It's used to read the repository and not kept. A public repository
							can be read without one, but GitHub allows few requests without a
							token.
						</span>
					</label>
					<div className="flex flex-wrap items-center gap-3">
						<Button
							disabled={isWorking || repo.trim() === ""}
							onClick={() => readApi("github")}
						>
							{reading === "github" ? <Spinner /> : null}
							Read repository
						</Button>
						{progress?.source === "github" && (
							<p
								role="status"
								className="text-xs text-muted-foreground tabular-nums"
							>
								{progressText(progress.progress, "github")}
							</p>
						)}
					</div>
				</section>
				<section className="flex flex-col gap-4">
					<div>
						<h2 className="text-sm font-semibold">Import from GitLab</h2>
						<p className="text-xs/relaxed text-muted-foreground">
							Read a project's issues through the GitLab API, on gitlab.com or
							your own instance. Issues, comments, labels, assignees and weights
							(as estimates) come across, open and closed become states,
							milestones become modules and iterations become cycles. Merge
							requests and attachments don't. You'll see exactly what will be
							created before anything is saved.
						</p>
					</div>
					<label className="flex flex-col gap-1 text-xs font-medium">
						GitLab address
						<Input
							value={gitlabUrl}
							onValueChange={(value) => setGitlabUrl(value)}
							placeholder="https://gitlab.com"
						/>
						<span className="font-normal text-muted-foreground">
							Leave it empty for gitlab.com.
						</span>
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium">
						Project
						<Input
							value={gitlabProject}
							onValueChange={(value) => setGitlabProject(value)}
							placeholder="group/project"
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium">
						Access token
						<Input
							type="password"
							autoComplete="off"
							value={gitlabToken}
							onValueChange={(value) => setGitlabToken(value)}
							placeholder="glpat-…"
						/>
						<span className="font-normal text-muted-foreground">
							A personal access token with the read_api scope. It's used to read
							the project and not kept. A public project can be read without
							one.
						</span>
					</label>
					<div className="flex flex-wrap items-center gap-3">
						<Button
							disabled={isWorking || gitlabProject.trim() === ""}
							onClick={() => readApi("gitlab")}
						>
							{reading === "gitlab" ? <Spinner /> : null}
							Read project
						</Button>
						{progress?.source === "gitlab" && (
							<p
								role="status"
								className="text-xs text-muted-foreground tabular-nums"
							>
								{progressText(progress.progress, "gitlab")}
							</p>
						)}
					</div>
				</section>
				<section className="flex flex-col gap-4">
					<div>
						<h2 className="text-sm font-semibold">Import from Jira</h2>
						<p className="text-xs/relaxed text-muted-foreground">
							Upload a Jira CSV export ("Export Excel CSV (all fields)" in the
							issue search). Projects, work items, sub-tasks, assignees, story
							points, comments, issue links, sprints and fix and affected
							versions come across. Attachments don't. The export has no sprint
							dates, so you give them when you review the import. You'll see
							exactly what will be created before anything is saved.
						</p>
					</div>
					<label className="flex flex-col gap-1 text-xs font-medium">
						Jira site address (optional)
						<Input
							value={baseUrl}
							onValueChange={(value) => setBaseUrl(value)}
							placeholder="https://your-team.atlassian.net"
						/>
						<span className="font-normal text-muted-foreground">
							Adds a link back to Jira on every imported item.
						</span>
					</label>
					<div>
						<input
							ref={fileInput}
							type="file"
							accept=".csv,text/csv"
							className="hidden"
							onChange={(e) => onFile(e.target.files?.[0], "jira")}
						/>
						<Button
							disabled={isWorking}
							onClick={() => fileInput.current?.click()}
						>
							{isWorking && reading === null ? <Spinner /> : null}
							Choose CSV file
						</Button>
					</div>
				</section>
				<section className="flex flex-col gap-4">
					<div>
						<h2 className="text-sm font-semibold">Import from Linear</h2>
						<p className="text-xs/relaxed text-muted-foreground">
							Upload a Linear CSV export (Export CSV in Linear's Import/Export
							settings). Each team becomes a project, and work items,
							sub-issues, assignees, priorities, estimates, labels and cycles
							with their dates come across. Linear projects become modules.
							Comments and attachments aren't in the export. You'll see exactly
							what will be created before anything is saved.
						</p>
					</div>
					<div>
						<input
							ref={linearInput}
							type="file"
							accept=".csv,text/csv"
							className="hidden"
							aria-label="Linear CSV file"
							onChange={(e) => onFile(e.target.files?.[0], "linear")}
						/>
						<Button
							disabled={isWorking}
							onClick={() => linearInput.current?.click()}
						>
							Choose Linear CSV file
						</Button>
					</div>
				</section>
			</div>
		);
	}

	const sprintWord =
		source === "linear"
			? "cycle"
			: source === "gitlab"
				? "iteration"
				: "sprint";

	const included = plan.projects.filter((project) => project.include);

	return (
		<div className="flex flex-col gap-8">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h2 className="text-sm font-semibold">Review the import</h2>
					<p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
						{fileName}. Nothing has been saved yet.
					</p>
				</div>
				<Button variant="ghost" size="sm" onClick={reset}>
					Start over
				</Button>
			</div>

			{plan.errors.length > 0 && (
				<Alert variant="destructive">
					<AlertTitle>Fix these before importing</AlertTitle>
					<AlertDescription>
						<ul className="list-disc pl-4">
							{plan.errors.map((error) => (
								<li key={error}>{error}</li>
							))}
						</ul>
					</AlertDescription>
				</Alert>
			)}
			{plan.warnings.length > 0 && (
				<Alert>
					<AlertTitle>Worth knowing</AlertTitle>
					<AlertDescription>
						<ul className="list-disc pl-4">
							{plan.warnings.map((warning) => (
								<li key={warning}>{warning}</li>
							))}
						</ul>
					</AlertDescription>
				</Alert>
			)}

			{source === "jira" && (
				<label className="flex flex-col gap-1 text-xs font-medium">
					Jira site address (optional)
					<Input
						value={baseUrl}
						onValueChange={(value) => setBaseUrl(value)}
						placeholder="https://your-team.atlassian.net"
					/>
				</label>
			)}

			<section className="flex flex-col gap-2">
				<SectionTitle>Projects</SectionTitle>
				{plan.projects.map((project) => {
					const edit = projects[project.sourceKey];
					if (!edit) return null;
					const patch = (change: Partial<ProjectEdit>) =>
						setProjects({
							...projects,
							[project.sourceKey]: { ...edit, ...change },
						});
					return (
						<div
							key={project.sourceKey}
							className="flex flex-col gap-2 rounded-md border p-3"
						>
							<label className="flex items-center gap-3">
								<Switch
									aria-label={`Import ${project.sourceName}`}
									checked={edit.include}
									onCheckedChange={(include) => patch({ include })}
								/>
								<span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
									{project.sourceName}{" "}
									<span className="font-normal text-muted-foreground">
										({project.sourceKey})
									</span>
								</span>
							</label>
							{edit.include && (
								<div className="flex flex-col gap-2 sm:flex-row">
									<Input
										aria-label={`Name for ${project.sourceKey}`}
										value={edit.name}
										maxLength={32}
										onValueChange={(value) => patch({ name: value })}
									/>
									<Input
										aria-label={`Id for ${project.sourceKey}`}
										className="sm:w-24 sm:shrink-0"
										value={edit.id}
										maxLength={5}
										aria-invalid={project.idProblem !== null}
										onValueChange={(value) =>
											patch({ id: value.toUpperCase() })
										}
									/>
									<Select
										items={ACCESS_ITEMS}
										value={edit.access}
										onValueChange={(access) =>
											access &&
											patch({ access: access as ProjectEdit["access"] })
										}
									>
										<SelectTrigger
											aria-label={`Access for ${project.sourceKey}`}
											className="sm:w-28 sm:shrink-0"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{ACCESS_ITEMS.map((item) => (
												<SelectItem key={item.value} value={item.value}>
													{item.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
							)}
							{project.idProblem && edit.include && (
								<p className="text-xs text-destructive">
									{ID_PROBLEMS[project.idProblem]}
								</p>
							)}
							{project.alreadyImported && !edit.include && (
								<p className="text-xs text-muted-foreground">
									Already imported into this workspace, so it's left out. To
									import it again, delete the imported project first.
								</p>
							)}
							<p className="text-xs text-muted-foreground">
								{project.workItems} work items ({project.subItems} sub-items),{" "}
								{project.comments} comments, {project.relations} relations,{" "}
								{project.labels} labels, {project.cycles} cycle(s),{" "}
								{project.modules} module(s),{" "}
								{project.releases > 0 && `${project.releases} release(s), `}
								{project.customFields > 0 &&
									`${project.customFields} custom field(s), `}
								{project.members} member(s) added
								{project.states.length > 0 &&
									`. States: ${project.states.join(", ")}`}
							</p>
						</div>
					);
				})}
			</section>

			<section className="flex flex-col gap-2">
				<SectionTitle>{sourceName} statuses to smelp states</SectionTitle>
				{plan.statuses.map((status) => (
					<div key={status.name} className="flex items-center gap-3">
						<div className="flex min-w-0 flex-1 flex-col">
							<span className="text-sm [overflow-wrap:anywhere]">
								{status.name || "(no status)"}
							</span>
							<span className="text-xs text-muted-foreground">
								{status.count} item(s)
								{source === "jira" &&
									status.category &&
									`, Jira category ${status.category}`}
							</span>
						</div>
						<Select
							items={TARGET_ITEMS}
							value={statuses[status.name] ?? status.target}
							onValueChange={(target) =>
								target &&
								setStatuses({
									...statuses,
									[status.name]: target as StateTarget,
								})
							}
						>
							<SelectTrigger
								aria-label={`State for ${status.name}`}
								className="w-32 shrink-0"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{TARGET_ITEMS.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				))}
				<p className="text-xs text-muted-foreground">
					The original {sourceName} status stays in each item's description.
				</p>
			</section>

			{plan.sprints.length > 0 && (
				<section className="flex flex-col gap-2">
					<SectionTitle>
						{sourceName} {sprintWord}s to cycles
					</SectionTitle>
					{plan.sprints.map((sprint) => {
						const edit = sprints[sprint.name];
						if (!edit) return null;
						const patch = (change: Partial<SprintEdit>) =>
							setSprints({
								...sprints,
								[sprint.name]: { ...edit, ...change },
							});
						return (
							<div
								key={sprint.name}
								className="flex flex-col gap-2 rounded-md border p-3"
							>
								<label className="flex items-center gap-3">
									<Switch
										aria-label={`Import ${sprint.name}`}
										checked={edit.include}
										onCheckedChange={(include) => patch({ include })}
									/>
									<div className="flex min-w-0 flex-1 flex-col">
										<span className="text-sm font-medium [overflow-wrap:anywhere]">
											{sprint.name}
										</span>
										<span className="text-xs text-muted-foreground">
											{sprint.items} item(s)
										</span>
									</div>
								</label>
								{edit.include && (
									<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
										<label className="flex flex-col gap-1 text-xs text-muted-foreground">
											Start
											<Input
												type="date"
												aria-label={`Start of ${sprint.name}`}
												value={edit.startDate}
												onValueChange={(value) => patch({ startDate: value })}
											/>
										</label>
										<label className="flex flex-col gap-1 text-xs text-muted-foreground">
											End
											<Input
												type="date"
												aria-label={`End of ${sprint.name}`}
												value={edit.endDate}
												min={edit.startDate || undefined}
												onValueChange={(value) => patch({ endDate: value })}
											/>
										</label>
									</div>
								)}
							</div>
						);
					})}
					<p className="text-xs text-muted-foreground">
						Each {sprintWord} you switch on becomes a cycle in every project
						with items in it. An item carried over between {sprintWord}s goes
						into its last one. Those you leave off are skipped, and their items
						come across without a cycle.
					</p>
				</section>
			)}

			{plan.releases.length > 0 && (
				<section className="flex flex-col gap-2">
					<SectionTitle>{sourceName} versions to releases</SectionTitle>
					<ul className="flex flex-col gap-1">
						{plan.releases.map((release) => (
							<li
								key={release.name}
								className="flex items-baseline justify-between gap-3 text-sm"
							>
								<span className="min-w-0 [overflow-wrap:anywhere]">
									{release.name}
								</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{release.items} item(s)
								</span>
							</li>
						))}
					</ul>
					<p className="text-xs text-muted-foreground">
						Each version becomes an unreleased release in every project with
						items in it, set on those items as their fix or affected release.
					</p>
				</section>
			)}

			<section className="flex flex-col gap-2">
				<SectionTitle>
					{sourceName} users to people in this workspace
				</SectionTitle>
				{plan.users.length === 0 && (
					<p className="text-xs text-muted-foreground">
						No assignees or commenters to match.
					</p>
				)}
				{plan.users.map((user) => {
					const items = [
						{ label: "Not matched (unassigned)", value: NO_USER },
						...plan.candidates.map((c) => ({
							label: `${c.displayName} (${c.email})`,
							value: c.id,
						})),
					];
					return (
						<div key={user.key} className="flex items-center gap-3">
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="text-sm [overflow-wrap:anywhere]">
									{user.name}
								</span>
								<span className="text-xs text-muted-foreground">
									{user.assigned} assigned, {user.comments} comments
								</span>
							</div>
							<Select
								items={items}
								value={users[user.key] ?? NO_USER}
								onValueChange={(value) =>
									value &&
									setUsers({
										...users,
										[user.key]: value === NO_USER ? null : value,
									})
								}
							>
								<SelectTrigger
									aria-label={`Person for ${user.name}`}
									className="w-56 shrink-0"
								>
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
				})}
				<p className="text-xs text-muted-foreground">
					Unmatched people's items are left unassigned, and their comments are
					kept with their {sourceName} name in the text. People you match become
					members of the projects they appear in.
				</p>
			</section>

			{plan.customFields.length > 0 && (
				<section className="flex flex-col gap-2">
					<SectionTitle>{sourceName} custom fields</SectionTitle>
					{plan.customFields.map((field) => (
						<div key={field.name} className="flex items-center gap-3">
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="text-sm [overflow-wrap:anywhere]">
									{field.name}
								</span>
								<span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
									{field.items} item(s)
									{field.repeated && ", several values per item"}. Like{" "}
									{field.samples.join(", ")}
								</span>
								{field.skippedValues > 0 && (
									<span className="text-xs text-muted-foreground">
										{field.skippedValues} value(s) don't fit{" "}
										{fieldChoiceLabel(field.choice).toLowerCase()} and are
										skipped.
									</span>
								)}
							</div>
							<Select
								items={FIELD_CHOICES.map((item) => ({
									...item,
									label:
										item.value === field.suggested
											? `${item.label} (suggested)`
											: item.label,
								}))}
								value={fields[field.name] ?? field.choice}
								onValueChange={(choice) =>
									choice &&
									setFields({ ...fields, [field.name]: choice as FieldChoice })
								}
							>
								<SelectTrigger
									aria-label={`Import ${field.name} as`}
									className="w-44 shrink-0"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{FIELD_CHOICES.map((item) => (
										<SelectItem key={item.value} value={item.value}>
											{item.value === field.suggested
												? `${item.label} (suggested)`
												: item.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					))}
					<p className="text-xs text-muted-foreground">
						Each field you import is added to every project with values for it.
						The suggestion comes from the values: number or date when every
						value is one, person when every value is someone in the list above,
						multi select when {sourceName} repeats the column, select when there
						are at most 20 different values and one repeats, and text otherwise.
						Values that don't fit the type you choose are skipped and kept in
						the item's description.
					</p>
				</section>
			)}

			<div className="flex flex-col gap-2 border-t pt-4">
				{isStale && (
					<p className="text-xs text-muted-foreground">
						You changed something. Check again to see the updated result before
						importing.
					</p>
				)}
				<div className="flex flex-wrap gap-2">
					<Button variant="outline" disabled={isWorking} onClick={check}>
						{isWorking && <Spinner />}
						Check again
					</Button>
					<AlertDialog pendingAnnouncement="Importing">
						<AlertDialogTrigger
							render={
								<Button
									disabled={
										isWorking ||
										isStale ||
										plan.errors.length > 0 ||
										included.length === 0
									}
								/>
							}
						>
							Import {plan.totals.workItems} work items
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Import into this workspace?</AlertDialogTitle>
								<AlertDialogDescription>
									This creates {plan.totals.projects} project(s) with{" "}
									{plan.totals.workItems} work items, {plan.totals.cycles}{" "}
									cycle(s), {plan.totals.comments} comments and{" "}
									{plan.totals.relations} relations. It's all or nothing. To
									undo it, delete the projects.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<AlertDialogAction action={runImport}>Import</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</div>
			</div>
		</div>
	);
}
