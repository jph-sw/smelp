import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
	type KeyboardEvent,
	type PointerEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	formatTargetDate,
	percentDone,
} from "#/components/module/module-progress";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { ProjectHeader } from "#/components/project/project-header";
import { Button } from "#/components/ui/button";
import { usePageTitle } from "#/hooks/use-page-title";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import { issuesQueryOptions } from "#/lib/data/issue";
import { modulesQueryOptions, updateModule } from "#/lib/data/module";
import { projectQueryOptions } from "#/lib/data/project";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import { releasesQueryOptions } from "#/lib/data/release";
import { addDays, formatDay, MAX_DAY } from "#/lib/day";
import { localDay } from "#/lib/due-date";
import { toastError } from "#/lib/errors";
import {
	DAY_WIDTH,
	daysBetween,
	isZoom,
	moduleSpan,
	placeSpan,
	type Span,
	tickLabel,
	timelineRange,
	timelineTicks,
	ZOOMS,
	type Zoom,
} from "#/lib/timeline";
import { cn } from "#/lib/utils";

const DEFAULT_ZOOM: Zoom = "month";
const ZOOM_LABELS: Record<Zoom, string> = {
	week: "Weeks",
	month: "Months",
	quarter: "Quarters",
};

export const Route = createFileRoute(
	"/(workspace)/$id/projects/$projectId/timeline",
)({
	component: RouteComponent,
	validateSearch: (search: Record<string, unknown>): { zoom?: Zoom } =>
		isZoom(search.zoom) && search.zoom !== DEFAULT_ZOOM
			? { zoom: search.zoom }
			: {},
	loader: async ({ context: { queryClient }, params: { projectId } }) => {
		await Promise.all([
			ensureProjectAccessData(queryClient, projectId),
			queryClient.ensureQueryData(modulesQueryOptions({ projectId })),
			queryClient.ensureQueryData(cyclesQueryOptions({ projectId })),
			queryClient.ensureQueryData(issuesQueryOptions({ projectId })),
			queryClient.ensureQueryData(releasesQueryOptions({ projectId })),
		]);
	},
});

type TimelineModule = Awaited<
	ReturnType<ReturnType<typeof modulesQueryOptions>["queryFn"] & {}>
>[number];

// Progress counts completed points; a module without estimates counts items.
function progressOf(module: TimelineModule) {
	const { points } = module.progress;
	return points.total > 0
		? Math.round((points.done / points.total) * 100)
		: percentDone(module.progress);
}

function RouteComponent() {
	const { id: workspaceId, projectId } = Route.useParams();
	const zoom = Route.useSearch().zoom ?? DEFAULT_ZOOM;
	const navigate = Route.useNavigate();
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId }),
	);
	usePageTitle(`Timeline · ${project.name}`);
	const { data: modules } = useSuspenseQuery(
		modulesQueryOptions({ projectId }),
	);
	const { data: cycles } = useSuspenseQuery(cyclesQueryOptions({ projectId }));
	const { data: issues } = useSuspenseQuery(issuesQueryOptions({ projectId }));
	const { data: releases } = useSuspenseQuery(
		releasesQueryOptions({ projectId }),
	);
	const { canManage, isArchived } = useProjectAccess(projectId);
	const canEditDates = canManage && !isArchived;

	const today = localDay();
	const placed = modules.flatMap((module) => {
		const span = moduleSpan(module, issues);
		return span ? [{ module, span }] : [];
	});
	const undated = modules.filter((module) => !module.targetDate);
	// Archived releases are out of the way on the Releases tab, and here too.
	const datedReleases = releases.flatMap((release) =>
		release.releaseDate && release.status !== "archived"
			? [{ ...release, releaseDate: release.releaseDate }]
			: [],
	);
	const range = timelineRange(
		[
			...cycles.map((cycle) => ({
				start: cycle.startDate,
				end: cycle.endDate,
			})),
			...placed.map(({ span }) => span),
			...datedReleases.map((release) => ({
				start: release.releaseDate,
				end: release.releaseDate,
			})),
		],
		today,
		zoom,
	);
	const dayWidth = DAY_WIDTH[zoom];
	const width = (daysBetween(range.start, range.end) + 1) * dayWidth;
	const ticks = timelineTicks(range, zoom);
	const todayLeft = daysBetween(range.start, today) * dayWidth;

	const scroller = useRef<HTMLDivElement>(null);
	const scrollToToday = (behavior: ScrollBehavior) => {
		const element = scroller.current;
		if (!element) return;
		element.scrollTo({
			left: Math.max(0, todayLeft - element.clientWidth / 3),
			behavior,
		});
	};
	// Each zoom opens with today in view.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only on a zoom change
	useLayoutEffect(() => scrollToToday("instant"), [zoom]);

	const queryClient = useQueryClient();
	const changeTarget = useMutation({
		mutationFn: ({ id, targetDate }: { id: string; targetDate: string }) =>
			updateModule({ id, targetDate }),
		onMutate: async ({ id, targetDate }) => {
			const key = modulesQueryOptions({ projectId }).queryKey;
			await queryClient.cancelQueries({ queryKey: key });
			const before = queryClient.getQueryData(key);
			queryClient.setQueryData(key, (old) =>
				old?.map((module) =>
					module.id === id ? { ...module, targetDate } : module,
				),
			);
			return { before };
		},
		onError: (error, _input, context) => {
			if (context?.before) {
				queryClient.setQueryData(
					modulesQueryOptions({ projectId }).queryKey,
					context.before,
				);
			}
			toastError(error, "Couldn't change the target date.");
		},
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: ["modules", projectId] }),
				queryClient.invalidateQueries({ queryKey: ["module"] }),
				queryClient.invalidateQueries({ queryKey: ["activity"] }),
			]),
	});

	const left = (day: string) => daysBetween(range.start, day) * dayWidth;
	const spanStyle = (span: Span) => {
		const { offset, length } = placeSpan(range, span);
		return { left: offset * dayWidth, width: length * dayWidth };
	};

	return (
		<div className="flex h-full w-full min-h-0 flex-col overflow-hidden">
			<ProjectHeader
				workspaceId={workspaceId}
				projectId={projectId}
				section="timeline"
			/>
			{isArchived && <ArchivedBanner className="mx-4 mt-3" />}
			<div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
				<h1 className="text-lg font-medium">Timeline</h1>
				<div className="flex items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						onClick={() => scrollToToday("smooth")}
					>
						Today
					</Button>
					<fieldset className="flex items-center gap-0.5 rounded-md border p-0.5">
						<legend className="sr-only">Zoom</legend>
						{ZOOMS.map((option) => (
							<Button
								key={option}
								size="sm"
								variant="ghost"
								className="h-7 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
								aria-pressed={zoom === option}
								onClick={() =>
									navigate({
										search: option === DEFAULT_ZOOM ? {} : { zoom: option },
										replace: true,
									})
								}
							>
								{ZOOM_LABELS[option]}
							</Button>
						))}
					</fieldset>
				</div>
			</div>
			{cycles.length === 0 &&
			placed.length === 0 &&
			datedReleases.length === 0 ? (
				<p className="px-4 text-sm text-muted-foreground">
					Nothing to show yet. Cycles, modules with a target date and releases
					with a release date appear here.
				</p>
			) : (
				<div
					ref={scroller}
					className="relative min-h-0 flex-1 overflow-auto border-t"
				>
					<div className="relative min-h-full" style={{ width }}>
						{/* Grid lines and the cycles' shading run the full height. */}
						<div aria-hidden className="pointer-events-none absolute inset-0">
							{cycles.map((cycle) => (
								<div
									key={cycle.id}
									className={cn(
										"absolute inset-y-0",
										cycle.status === "current"
											? "bg-primary/5"
											: "bg-secondary/40",
									)}
									style={spanStyle({
										start: cycle.startDate,
										end: cycle.endDate,
									})}
								/>
							))}
							{ticks.map((tick) => (
								<div
									key={tick.day}
									className="absolute inset-y-0 border-l border-border/60"
									style={{ left: tick.offset * dayWidth }}
								/>
							))}
							{datedReleases.map((release) => (
								<div
									key={release.id}
									className="absolute inset-y-0 border-l border-dashed border-primary/50"
									style={{ left: left(release.releaseDate) + dayWidth / 2 }}
								/>
							))}
							<div
								className="absolute inset-y-0 z-10 border-l-2 border-destructive/70"
								style={{ left: todayLeft }}
							/>
						</div>
						{/* The tick labels and the Today pill get a row each, so early in a period the pill can't cover that period's label. */}
						<div className="sticky top-0 z-20 h-12 border-b bg-background">
							{ticks.map((tick) => (
								<span
									key={tick.day}
									className="absolute top-1.5 ps-1.5 text-xs whitespace-nowrap text-muted-foreground"
									style={{ left: tick.offset * dayWidth }}
								>
									{tickLabel(tick.day, zoom)}
								</span>
							))}
							<span
								className="absolute bottom-1.5 z-10 -translate-x-1/2 rounded bg-destructive px-1 text-xs text-white"
								style={{ left: todayLeft }}
							>
								Today
							</span>
						</div>
						<section aria-label="Cycles" className="relative h-11 border-b">
							{cycles.map((cycle) => (
								<Link
									key={cycle.id}
									to="/$id/projects/$projectId/cycles/$cycleId"
									params={{ id: workspaceId, projectId, cycleId: cycle.id }}
									aria-label={`${cycle.name}, ${formatDay(cycle.startDate)} to ${formatDay(cycle.endDate)}`}
									className={cn(
										"absolute top-2 flex h-7 min-w-1 items-center overflow-hidden rounded-md border px-2 text-xs font-medium whitespace-nowrap hover:underline",
										cycle.status === "current"
											? "border-primary/40 bg-primary/15"
											: "bg-secondary",
										cycle.status === "completed" && "text-muted-foreground",
									)}
									style={spanStyle({
										start: cycle.startDate,
										end: cycle.endDate,
									})}
								>
									<span className="truncate">{cycle.name}</span>
								</Link>
							))}
						</section>
						{datedReleases.length > 0 && (
							<section aria-label="Releases" className="relative h-9 border-b">
								{datedReleases.map((release) => (
									<Link
										key={release.id}
										to="/$id/projects/$projectId/releases/$releaseId"
										params={{
											id: workspaceId,
											projectId,
											releaseId: release.id,
										}}
										aria-label={`${release.name}, ${release.status === "released" ? "released" : "due"} ${formatTargetDate(release.releaseDate)}`}
										className={cn(
											"absolute top-2 flex h-5 items-center gap-1 text-xs font-medium whitespace-nowrap hover:underline",
											release.status === "released" && "text-muted-foreground",
										)}
										style={{
											left: left(release.releaseDate) + dayWidth / 2 - 5,
										}}
									>
										<span
											aria-hidden
											className={cn(
												"size-2.5 rotate-45 rounded-[2px] border border-primary",
												release.status === "released"
													? "bg-primary"
													: "bg-background",
											)}
										/>
										{release.name}
									</Link>
								))}
							</section>
						)}
						<section aria-label="Modules" className="relative py-2">
							{placed.map(({ module, span }) => (
								<ModuleBar
									key={module.id}
									module={module}
									span={span}
									style={spanStyle(span)}
									dayWidth={dayWidth}
									workspaceId={workspaceId}
									projectId={projectId}
									dateLeft={left}
									onChangeTarget={
										canEditDates
											? (targetDate) =>
													changeTarget.mutate({ id: module.id, targetDate })
											: undefined
									}
								/>
							))}
						</section>
					</div>
				</div>
			)}
			{undated.length > 0 && (
				<p className="shrink-0 border-t px-4 py-2 text-xs text-muted-foreground">
					No target date:{" "}
					{undated.map((module, index) => (
						<span key={module.id}>
							{index > 0 && ", "}
							<Link
								to="/$id/projects/$projectId/modules/$moduleId"
								params={{ id: workspaceId, projectId, moduleId: module.id }}
								className="underline underline-offset-3"
							>
								{module.name}
							</Link>
						</span>
					))}
				</p>
			)}
		</div>
	);
}

function ModuleBar({
	module,
	span,
	style,
	dayWidth,
	workspaceId,
	projectId,
	dateLeft,
	onChangeTarget,
}: {
	module: TimelineModule;
	span: Span;
	style: { left: number; width: number };
	dayWidth: number;
	workspaceId: string;
	projectId: string;
	dateLeft: (day: string) => number;
	onChangeTarget?: (targetDate: string) => void;
}) {
	// While the end is dragged, the bar follows it before anything is saved.
	const [draft, setDraft] = useState<string | null>(null);
	const drag = useRef<{ x: number; from: string } | null>(null);
	const end = draft ?? span.end;
	const width = dateLeft(addDays(end, 1)) - style.left;
	const percent = progressOf(module);
	const clamp = (day: string) =>
		day < span.start ? span.start : day > MAX_DAY ? MAX_DAY : day;

	const commit = () => {
		if (draft && draft !== span.end) onChangeTarget?.(draft);
		setDraft(null);
	};

	const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = { x: event.clientX, from: span.end };
	};
	const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
		const start = drag.current;
		if (!start) return;
		const days = Math.round((event.clientX - start.x) / dayWidth);
		setDraft(clamp(addDays(start.from, days)));
	};
	const onPointerUp = () => {
		drag.current = null;
		commit();
	};
	const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (step) {
			event.preventDefault();
			setDraft(clamp(addDays(end, step * (event.shiftKey ? 7 : 1))));
		} else if (event.key === "Enter") {
			event.preventDefault();
			commit();
		} else if (event.key === "Escape") {
			setDraft(null);
		}
	};

	return (
		<div className="relative h-10">
			<div
				className="absolute top-1.5 flex h-7 items-center"
				style={{ left: style.left, width: Math.max(width, dayWidth) }}
			>
				<Link
					to="/$id/projects/$projectId/modules/$moduleId"
					params={{ id: workspaceId, projectId, moduleId: module.id }}
					aria-label={`${module.name}, due ${formatTargetDate(end)}, ${percent}% done`}
					className="group relative flex h-full w-full min-w-0 items-center overflow-visible rounded-md border border-primary/40 bg-primary/10"
				>
					<span
						aria-hidden
						className="absolute inset-y-0 start-0 rounded-md bg-primary/30"
						style={{ width: `${percent}%` }}
					/>
					<span className="relative ps-2 text-xs font-medium whitespace-nowrap group-hover:underline">
						{module.name}
						<span className="ms-2 font-normal text-muted-foreground">
							{percent}%
						</span>
					</span>
				</Link>
				{onChangeTarget && (
					<button
						type="button"
						aria-label={`Change the target date of ${module.name}, now ${formatTargetDate(end)}`}
						className="absolute -end-1 top-0 h-full w-2.5 cursor-ew-resize touch-none rounded-sm bg-primary/60 opacity-0 transition-opacity hover:opacity-100 focus-visible:opacity-100 data-[dragging]:opacity-100"
						data-dragging={draft ? "" : undefined}
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={onPointerUp}
						onPointerCancel={() => {
							drag.current = null;
							setDraft(null);
						}}
						onKeyDown={onKeyDown}
						onBlur={commit}
					/>
				)}
			</div>
			{draft && (
				<span
					className="absolute top-2.5 ps-3 text-xs whitespace-nowrap text-muted-foreground"
					style={{ left: style.left + width }}
				>
					{formatTargetDate(draft)}
				</span>
			)}
		</div>
	);
}
