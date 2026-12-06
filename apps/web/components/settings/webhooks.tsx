import {
	useMutation,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmButton } from "#/components/confirm-button";
import { CopyLink } from "#/components/copy-link";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import { toast } from "#/components/ui/toast";
import {
	createWebhook,
	deleteWebhook,
	redeliverWebhook,
	regenerateWebhookSecret,
	testWebhook,
	updateWebhook,
	type Webhook,
	type WebhookDelivery,
	type WebhookScope,
	webhookDeliveriesQueryOptions,
	webhooksQueryOptions,
} from "#/lib/data/webhook";
import { toastError } from "#/lib/errors";
import { formatRelativeTime } from "#/lib/utils";

const EVENT_LABELS: Record<string, string> = {
	"issue.created": "Work item created",
	"issue.updated": "Work item edited",
	"issue.status_changed": "State changed",
	"issue.assigned": "Assignee changed",
	"issue.deleted": "Work item deleted",
	"issue.restored": "Work item restored",
	"issue.moved": "Moved to another project",
	"issue.label_added": "Label added",
	"issue.label_removed": "Label removed",
	"issue.custom_field_changed": "Field changed",
	"issue.relation_added": "Relation added",
	"issue.relation_removed": "Relation removed",
	"issue.link_added": "Link added",
	"issue.link_updated": "Link edited",
	"issue.link_removed": "Link removed",
	"issue.attachment_added": "File attached",
	"issue.attachment_removed": "File removed",
	"issue.pull_request_linked": "Pull request linked",
	"issue.pull_request_merged": "Pull request merged",
	"issue.pull_request_unlinked": "Pull request unlinked",
	"issue.release_added": "Release added",
	"issue.release_removed": "Release removed",
	"comment.created": "Comment added",
	"comment.updated": "Comment edited",
	"intake_report.created": "Report received",
	"release.released": "Release released",
};

const eventLabel = (type: string) => EVENT_LABELS[type] ?? type;

type Format = Webhook["format"];

const FORMATS: Record<Format, { label: string; placeholder: string }> = {
	json: {
		label: "JSON (signed)",
		placeholder: "https://example.com/smelp-hook",
	},
	slack: {
		label: "Slack",
		placeholder: "https://hooks.slack.com/services/…",
	},
	discord: {
		label: "Discord",
		placeholder: "https://discord.com/api/webhooks/…",
	},
	mattermost: {
		label: "Mattermost",
		placeholder: "https://mattermost.example.com/hooks/…",
	},
	ntfy: { label: "ntfy", placeholder: "https://ntfy.sh/your-topic" },
};

export function Webhooks({
	scope,
	readOnly,
}: {
	scope: WebhookScope;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const options = webhooksQueryOptions(scope);
	const {
		data: { webhooks, eventTypes, formats, chatDefaultEvents },
	} = useSuspenseQuery(options);
	// Only creating and regenerating return the secret, so it shows until the
	// page is left and is never read back.
	const [secret, setSecret] = useState<{
		webhookId: string;
		secret: string;
	} | null>(null);
	const [formKey, setFormKey] = useState(0);

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: options.queryKey });
	const showSecret = async (result: { id: string; secret: string }) => {
		setSecret({ webhookId: result.id, secret: result.secret });
		await refresh();
	};

	const create = useMutation({
		mutationFn: createWebhook,
		onSuccess: async (result) => {
			setFormKey((key) => key + 1);
			await showSecret(result);
		},
		onError: (e) => toastError(e, "Couldn't add the webhook."),
	});

	return (
		<div className="flex flex-col gap-6">
			{webhooks.length === 0 && (
				<p className="text-sm text-muted-foreground">No webhooks yet.</p>
			)}
			{webhooks.map((webhook) => (
				<WebhookCard
					key={webhook.id}
					scope={scope}
					webhook={webhook}
					eventTypes={eventTypes}
					formats={formats}
					secret={secret?.webhookId === webhook.id ? secret.secret : null}
					onSecret={showSecret}
					onDeleted={() => {
						if (secret?.webhookId === webhook.id) setSecret(null);
					}}
					readOnly={readOnly}
				/>
			))}
			{!readOnly && (
				<section
					aria-labelledby="add-webhook"
					className="flex flex-col gap-4 rounded-lg border p-4"
				>
					<h2 id="add-webhook" className="text-sm font-medium">
						Add a webhook
					</h2>
					<WebhookForm
						key={formKey}
						eventTypes={eventTypes}
						formats={formats}
						chatDefaultEvents={chatDefaultEvents}
						initialUrl=""
						initialFormat="json"
						initialEvents={eventTypes}
						submitLabel="Add webhook"
						pending={create.isPending}
						onSubmit={(url, format, events) =>
							create.mutate({ ...scope, url, format, events })
						}
					/>
				</section>
			)}
			<div className="space-y-2 text-sm text-muted-foreground">
				<p>
					Slack, Discord, Mattermost and ntfy get a short message saying who
					changed which item, with a link to it. Paste the incoming webhook
					address the service gives you, or an ntfy topic's address.
				</p>
				<p>
					JSON webhooks get each event as a JSON POST. Check it came from smelp
					by computing an HMAC-SHA256 of the X-Smelp-Timestamp header, a dot and
					the raw body, keyed with the webhook's secret, and comparing it with
					the X-Smelp-Signature header after "sha256=". Refuse old timestamps,
					and use the event's id to skip one you've already handled.
				</p>
				<p>
					A delivery that doesn't get a 2xx answer within 10 seconds is tried
					again, up to six times over about seven hours.
				</p>
			</div>
		</div>
	);
}

type EventType = Parameters<typeof createWebhook>[0]["events"][number];

function WebhookForm({
	eventTypes,
	formats,
	chatDefaultEvents,
	initialUrl,
	initialFormat,
	initialEvents,
	submitLabel,
	pending,
	onSubmit,
	onCancel,
}: {
	eventTypes: string[];
	formats: Format[];
	/** Picked for a new chat webhook until someone changes the events. */
	chatDefaultEvents?: string[];
	initialUrl: string;
	initialFormat: Format;
	initialEvents: string[];
	submitLabel: string;
	pending: boolean;
	onSubmit: (url: string, format: Format, events: EventType[]) => void;
	onCancel?: () => void;
}) {
	const [url, setUrl] = useState(initialUrl);
	const [format, setFormat] = useState(initialFormat);
	const [events, setEvents] = useState(() => new Set(initialEvents));
	const [eventsTouched, setEventsTouched] = useState(false);
	const formatItems = formats.map((value) => ({
		value,
		label: FORMATS[value].label,
	}));
	const changeFormat = (next: Format) => {
		setFormat(next);
		// Chat rooms want a few events, not every edit; JSON receivers want all.
		if (chatDefaultEvents && !eventsTouched) {
			setEvents(new Set(next === "json" ? eventTypes : chatDefaultEvents));
		}
	};
	const pickEvents = (update: (current: Set<string>) => Set<string>) => {
		setEventsTouched(true);
		setEvents(update);
	};
	const allChecked = events.size === eventTypes.length;
	const canSubmit = url.trim() !== "" && events.size > 0;

	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (!canSubmit) return;
				onSubmit(
					url.trim(),
					format,
					eventTypes.filter((type) => events.has(type)) as EventType[],
				);
			}}
		>
			<div className="flex flex-wrap gap-2">
				<Select
					items={formatItems}
					value={format}
					onValueChange={(next) => next && changeFormat(next as Format)}
				>
					<SelectTrigger aria-label="Send as" className="w-40 shrink-0">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{formatItems.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Input
					aria-label="Payload URL"
					className="min-w-0 flex-1 basis-64"
					placeholder={FORMATS[format].placeholder}
					maxLength={2000}
					autoComplete="off"
					inputMode="url"
					value={url}
					onValueChange={(value) => setUrl(value)}
				/>
			</div>
			<fieldset className="flex flex-col gap-2">
				<legend className="mb-2 text-sm font-medium">Events</legend>
				<label className="flex items-center gap-2 text-sm">
					<Checkbox
						checked={allChecked}
						onCheckedChange={(checked) =>
							pickEvents(() => new Set(checked === true ? eventTypes : []))
						}
					/>
					All work item events
				</label>
				<div className="grid gap-2 pl-6 sm:grid-cols-2">
					{eventTypes.map((type) => (
						<label key={type} className="flex items-center gap-2 text-sm">
							<Checkbox
								checked={events.has(type)}
								onCheckedChange={(checked) =>
									pickEvents((current) => {
										const next = new Set(current);
										if (checked === true) next.add(type);
										else next.delete(type);
										return next;
									})
								}
							/>
							{eventLabel(type)}
						</label>
					))}
				</div>
			</fieldset>
			<div className="flex flex-wrap gap-2">
				<Button type="submit" disabled={!canSubmit || pending}>
					{submitLabel}
				</Button>
				{onCancel && (
					<Button type="button" variant="outline" onClick={onCancel}>
						Cancel
					</Button>
				)}
			</div>
		</form>
	);
}

function WebhookCard({
	scope,
	webhook,
	eventTypes,
	formats,
	secret,
	onSecret,
	onDeleted,
	readOnly,
}: {
	scope: WebhookScope;
	webhook: Webhook;
	eventTypes: string[];
	formats: Format[];
	secret: string | null;
	onSecret: (result: { id: string; secret: string }) => Promise<void>;
	onDeleted: () => void;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const listKey = webhooksQueryOptions(scope).queryKey;
	const [editing, setEditing] = useState(false);
	const [showLog, setShowLog] = useState(false);

	const replace = (updated: Webhook) =>
		queryClient.setQueryData(listKey, (data) =>
			data
				? {
						...data,
						webhooks: data.webhooks.map((existing) =>
							existing.id === updated.id ? updated : existing,
						),
					}
				: data,
		);

	const update = useMutation({
		mutationFn: updateWebhook,
		onSuccess: (updated) => {
			replace(updated);
			setEditing(false);
		},
		onError: (e) => toastError(e, "Couldn't save the webhook."),
	});
	const regenerate = useMutation({
		mutationFn: regenerateWebhookSecret,
		onSuccess: onSecret,
		onError: (e) => toastError(e, "Couldn't make a new secret."),
	});
	const sendTest = useMutation({
		mutationFn: testWebhook,
		onSuccess: (result) =>
			result.error === null
				? toast({ type: "success", description: "Test message sent." })
				: toast({
						type: "error",
						description: `The test message didn't arrive: ${result.error}`,
					}),
		onError: (e) => toastError(e, "Couldn't send a test message."),
	});
	const remove = useMutation({
		mutationFn: deleteWebhook,
		onSuccess: async () => {
			onDeleted();
			await queryClient.invalidateQueries({ queryKey: listKey });
		},
		onError: (e) => toastError(e, "Couldn't delete the webhook."),
	});

	const allEvents = webhook.events.length === eventTypes.length;

	return (
		<section
			aria-label={webhook.url}
			className="flex flex-col gap-4 rounded-lg border p-4"
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<h2 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
					{webhook.url}
				</h2>
				<label className="flex items-center gap-2 text-sm">
					<Switch
						checked={webhook.active}
						disabled={readOnly || update.isPending}
						onCheckedChange={(active) =>
							update.mutate({ webhookId: webhook.id, active })
						}
					/>
					Active
				</label>
			</div>
			{secret && (
				<CopyLink
					title="Secret"
					hint="It won't be shown again, so copy it now."
					link={secret}
					copiedMessage="Secret copied."
				/>
			)}
			{editing ? (
				<WebhookForm
					eventTypes={eventTypes}
					formats={formats}
					initialUrl={webhook.url}
					initialFormat={webhook.format}
					initialEvents={webhook.events}
					submitLabel="Save"
					pending={update.isPending}
					onSubmit={(url, format, events) =>
						update.mutate({ webhookId: webhook.id, url, format, events })
					}
					onCancel={() => setEditing(false)}
				/>
			) : (
				<p className="text-sm text-muted-foreground">
					{FORMATS[webhook.format].label}:{" "}
					{allEvents
						? "all work item events"
						: webhook.events.map(eventLabel).join(", ")}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button
					variant="outline"
					aria-expanded={showLog}
					onClick={() => setShowLog((open) => !open)}
				>
					{showLog ? "Hide deliveries" : "Recent deliveries"}
				</Button>
				{!readOnly && !editing && (
					<Button variant="outline" onClick={() => setEditing(true)}>
						Edit
					</Button>
				)}
				{!readOnly && (
					<Button
						variant="outline"
						disabled={sendTest.isPending}
						onClick={() => sendTest.mutate({ webhookId: webhook.id })}
					>
						Send test message
					</Button>
				)}
				{!readOnly && (
					<ConfirmButton
						buttonLabel="Regenerate secret"
						title="Make a new secret for this webhook?"
						description="Deliveries are signed with the new secret from now on, so the receiver needs it to check them."
						confirmLabel="Regenerate secret"
						disabled={regenerate.isPending}
						onConfirm={() => regenerate.mutate({ webhookId: webhook.id })}
					/>
				)}
				<ConfirmButton
					buttonLabel="Delete"
					title="Delete this webhook?"
					description="Nothing more is sent to it, and its delivery log goes with it."
					confirmLabel="Delete"
					disabled={remove.isPending}
					onConfirm={() => remove.mutate({ webhookId: webhook.id })}
				/>
			</div>
			{showLog && (
				<DeliveryLog
					webhookId={webhook.id}
					readOnly={readOnly || !webhook.active}
				/>
			)}
		</section>
	);
}

function deliveryOutcome(delivery: WebhookDelivery) {
	const answer =
		delivery.responseStatus !== null ? ` (${delivery.responseStatus})` : "";
	switch (delivery.status) {
		case "succeeded":
			return `Delivered${answer}`;
		case "failed":
			return `Failed after ${delivery.attempts} ${delivery.attempts === 1 ? "attempt" : "attempts"}${answer}`;
		case "pending":
			return delivery.attempts === 0
				? "Sending"
				: `Retrying, ${delivery.attempts} ${delivery.attempts === 1 ? "attempt" : "attempts"} so far${answer}`;
	}
}

function DeliveryLog({
	webhookId,
	readOnly,
}: {
	webhookId: string;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const options = webhookDeliveriesQueryOptions({ webhookId });
	const { data: deliveries, isPending, isError } = useQuery(options);

	const redeliver = useMutation({
		mutationFn: redeliverWebhook,
		// The new delivery shows at once, and again when its attempt finishes.
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: options.queryKey });
			setTimeout(
				() => queryClient.invalidateQueries({ queryKey: options.queryKey }),
				2000,
			);
		},
		onError: (e) => toastError(e, "Couldn't redeliver it."),
	});

	if (isPending) {
		return <p className="text-sm text-muted-foreground">Loading deliveries…</p>;
	}
	if (isError) {
		return (
			<p className="text-sm text-muted-foreground">
				Couldn't load the deliveries.
			</p>
		);
	}
	if (deliveries.length === 0) {
		return <p className="text-sm text-muted-foreground">Nothing sent yet.</p>;
	}
	return (
		<ul aria-label="Recent deliveries" className="flex flex-col divide-y">
			{deliveries.map((delivery) => (
				<li
					key={delivery.id}
					className="flex flex-wrap items-center justify-between gap-2 py-2"
				>
					<div className="min-w-0 space-y-0.5">
						<p className="text-sm">
							{eventLabel(delivery.eventType)}{" "}
							<span className="text-muted-foreground">
								{formatRelativeTime(delivery.createdAt)}
							</span>
						</p>
						<p
							className={
								delivery.status === "failed"
									? "text-xs text-destructive"
									: "text-xs text-muted-foreground"
							}
						>
							{deliveryOutcome(delivery)}
							{delivery.error && delivery.status !== "succeeded"
								? `: ${delivery.error}`
								: ""}
						</p>
					</div>
					{!readOnly && delivery.status !== "pending" && (
						<Button
							size="sm"
							variant="outline"
							disabled={redeliver.isPending}
							onClick={() => redeliver.mutate({ deliveryId: delivery.id })}
						>
							Redeliver
						</Button>
					)}
				</li>
			))}
		</ul>
	);
}
