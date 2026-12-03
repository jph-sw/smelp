import { InboxIcon, MailAdd01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import {
	type IntakeReport,
	intakeReportsQueryOptions,
	reportFormQueryOptions,
	useSubmitReport,
	useTriageMutations,
} from "#/lib/data/intake";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toast";

const TITLE_MAX = 120;
const DESCRIPTION_MAX = 5_000;

function ReportForm({
	projectId,
	signedIn,
	onSent,
}: {
	projectId: string;
	signedIn: boolean;
	onSent: () => void;
}) {
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [website, setWebsite] = useState("");
	const submit = useSubmitReport(projectId);
	const form = useQuery({
		...reportFormQueryOptions({ projectId }),
		enabled: !signedIn,
	});
	const ready = signedIn || form.data != null;
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (!title.trim() || !ready) return;
				submit.mutate(
					{
						title: title.trim(),
						description: description.trim(),
						formToken: form.data?.token,
						website: website || undefined,
					},
					{
						onSuccess: () => {
							toast({
								type: "success",
								description:
									"Report sent. The project's members will look at it.",
							});
							onSent();
						},
					},
				);
			}}
		>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="intake-title">Title</Label>
				<Input
					id="intake-title"
					required
					maxLength={TITLE_MAX}
					placeholder="What went wrong, or what's missing"
					value={title}
					onValueChange={(value) => setTitle(value)}
				/>
			</div>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="intake-description">Description</Label>
				<Textarea
					id="intake-description"
					className="min-h-28"
					maxLength={DESCRIPTION_MAX}
					placeholder="Steps to reproduce, what you expected, what happened"
					value={description}
					onValueChange={(value) => setDescription(value)}
				/>
			</div>
			{/* A trap for bots: people never see it, so a report that fills it is refused. */}
			<div
				aria-hidden
				className="absolute -left-[9999px] h-px w-px overflow-hidden"
			>
				<label>
					Website
					<input
						name="website"
						tabIndex={-1}
						autoComplete="off"
						value={website}
						onChange={(event) => setWebsite(event.target.value)}
					/>
				</label>
			</div>
			<DialogFooter>
				<Button
					type="submit"
					disabled={!title.trim() || !ready || submit.isPending}
				>
					Send report
				</Button>
			</DialogFooter>
		</form>
	);
}

/**
 * Lets someone outside the project send a report to its triage queue. Visitors
 * are asked to sign in first, unless the project takes their reports too.
 */
export function ReportButton({
	projectId,
	signedIn,
	visitorsAllowed,
}: {
	projectId: string;
	signedIn: boolean;
	visitorsAllowed: boolean;
}) {
	const [open, setOpen] = useState(false);
	const href = useLocation({ select: (location) => location.href });
	if (!signedIn && !visitorsAllowed) {
		return (
			<Button
				variant="ghost"
				className="shrink-0"
				render={<Link to="/signin" search={{ redirect: href }} />}
			>
				<HugeiconsIcon icon={MailAdd01Icon} />
				Sign in to report
			</Button>
		);
	}
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger render={<Button variant="ghost" className="shrink-0" />}>
				<HugeiconsIcon icon={MailAdd01Icon} />
				Report
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Send a report</DialogTitle>
					<DialogDescription>
						The project's members see it in triage and decide whether it becomes
						a work item.
					</DialogDescription>
				</DialogHeader>
				{/* Mounted fresh on each open, so it starts empty. */}
				{open && (
					<ReportForm
						projectId={projectId}
						signedIn={signedIn}
						onSent={() => setOpen(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function TriageItem({
	report,
	projectId,
}: {
	report: IntakeReport;
	projectId: string;
}) {
	const { accept, decline } = useTriageMutations(projectId);
	const busy = accept.isPending || decline.isPending;
	return (
		<li className="flex flex-col gap-2 py-3">
			<div className="min-w-0">
				<p className="font-medium break-words">{report.title}</p>
				<p className="text-xs text-muted-foreground">
					{report.reporterName ?? "A visitor"} ·{" "}
					{new Date(report.createdAt).toLocaleDateString()}
				</p>
			</div>
			{report.description && (
				<p className="line-clamp-6 text-sm whitespace-pre-wrap break-words text-muted-foreground">
					{report.description}
				</p>
			)}
			<div className="flex gap-2">
				<Button
					size="sm"
					disabled={busy}
					onClick={() =>
						accept.mutate(report.id, {
							onSuccess: ({ issueId }) =>
								toast({
									type: "success",
									description: `Accepted as ${issueId}.`,
								}),
						})
					}
				>
					Accept
				</Button>
				<Button
					size="sm"
					variant="outline"
					disabled={busy}
					onClick={() => decline.mutate(report.id)}
				>
					Decline
				</Button>
			</div>
		</li>
	);
}

/** Opens the project's triage queue, showing how many reports wait in it. */
export function TriageButton({
	projectId,
	intakeOn,
}: {
	projectId: string;
	/** With intake off, the button stays only while reports sent before still wait. */
	intakeOn: boolean;
}) {
	const { data: reports = [] } = useQuery(
		intakeReportsQueryOptions({ projectId }),
	);
	// A link to the board with #triage, like an inbox notification about a new
	// report, opens the queue.
	const router = useRouter();
	const location = useLocation();
	const linkedOpen = location.hash === "triage";
	const [clickedOpen, setClickedOpen] = useState(false);
	const onOpenChange = (open: boolean) => {
		setClickedOpen(open);
		if (!open && linkedOpen) {
			router.history.replace(`${location.pathname}${location.searchStr}`);
		}
	};
	if (!intakeOn && reports.length === 0) return null;
	return (
		<Dialog open={clickedOpen || linkedOpen} onOpenChange={onOpenChange}>
			<DialogTrigger render={<Button variant="ghost" className="shrink-0" />}>
				<HugeiconsIcon icon={InboxIcon} />
				Triage
				{reports.length > 0 && (
					<span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
						{reports.length}
					</span>
				)}
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Triage</DialogTitle>
					<DialogDescription>
						Reports from outside the project. Accepting one adds it to the
						backlog.
					</DialogDescription>
				</DialogHeader>
				{reports.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						No reports are waiting.
					</p>
				) : (
					<ul className="divide-y">
						{reports.map((report) => (
							<TriageItem
								key={report.id}
								report={report}
								projectId={projectId}
							/>
						))}
					</ul>
				)}
			</DialogContent>
		</Dialog>
	);
}
