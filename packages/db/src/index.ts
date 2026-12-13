import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { type BunFile, SQL } from "bun";
import { Logger } from "tslog";
import type { activity_logs } from "../types/tables/activity";
import type {
	issue_approval,
	state_approval_rule,
	state_approver,
} from "../types/tables/approval";
import type { attachment } from "../types/tables/attachment";
import type {
	api_token,
	auth_account,
	auth_email_verification,
	auth_passkey,
	auth_passkey_challenge,
	auth_password_reset,
	auth_recovery_code,
	auth_session,
	auth_space,
	auth_space_invite,
	auth_space_member,
	auth_two_factor,
	auth_two_factor_challenge,
	auth_user,
	auth_user_avatar,
	oauth_client,
	oauth_code,
} from "../types/tables/auth";
import {
	AUTOMATION_TARGETS,
	type automation_due_fired,
	type automation_rule,
	type automation_run,
	type automation_schedule,
} from "../types/tables/automation";
import type { calendar_feed } from "../types/tables/calendar_feed";
import type { comment } from "../types/tables/comment";
import {
	type comment_reaction,
	REACTION_EMOJIS,
} from "../types/tables/comment_reaction";
import {
	CUSTOM_FIELD_TYPES,
	type custom_field,
	type custom_field_value,
} from "../types/tables/custom_field";
import type { cycle } from "../types/tables/cycle";
import type { cycle_snapshot } from "../types/tables/cycle_snapshot";
import type { dashboard } from "../types/tables/dashboard";
import type { dashboard_gadget } from "../types/tables/dashboard_gadget";
import type { dashboard_home } from "../types/tables/dashboard_home";
import type { due_reminder } from "../types/tables/due_reminder";
import type {
	email_digest,
	email_digest_entry,
} from "../types/tables/email_digest";
import type {
	issue_github_ref,
	project_github_repo,
} from "../types/tables/github";
import type { import_record } from "../types/tables/import_record";
import type { intake_report } from "../types/tables/intake_report";
import { ISSUE_PRIORITIES, type issue } from "../types/tables/issue";
import type { issue_key_redirect } from "../types/tables/issue_key_redirect";
import type { issue_link } from "../types/tables/issue_link";
import type { issue_relation } from "../types/tables/issue_relation";
import type {
	issue_template,
	issue_template_field_value,
	issue_template_label,
} from "../types/tables/issue_template";
import {
	DEFAULT_ISSUE_TYPES,
	ISSUE_TYPE_KINDS,
	type issue_type,
} from "../types/tables/issue_type";
import type { issue_watcher } from "../types/tables/issue_watcher";
import type { issue_label, label } from "../types/tables/label";
import type { schema_migrations } from "../types/tables/migration";
import type { module } from "../types/tables/module";
import type { notification } from "../types/tables/notification";
import type { notification_preference } from "../types/tables/notification_preference";
import type { project, project_background } from "../types/tables/project";
import type { project_counter } from "../types/tables/project_counter";
import type { push_subscription } from "../types/tables/push_subscription";
import {
	ISSUE_RELEASE_KINDS,
	type issue_release,
	RELEASE_STATUSES,
	type release,
} from "../types/tables/release";
import {
	DEFAULT_RESOLUTIONS,
	type resolution,
} from "../types/tables/resolution";
import type { saved_search } from "../types/tables/saved_search";
import type { saved_search_subscription } from "../types/tables/saved_search_subscription";
import type { saved_view } from "../types/tables/saved_view";
import {
	REQUIRED_FIELDS,
	STATE_GROUP_COLORS,
	STATE_MOVABLE_BY,
	type state,
	type state_mover,
} from "../types/tables/state";
import type { state_transition } from "../types/tables/state_transition";
import type { webhook, webhook_delivery } from "../types/tables/webhook";
import type { workspace } from "../types/tables/workspace";

export function databasePath() {
	return process.env.DATABASE_PATH ?? "database.sqlite";
}

// A store, not a flag, so work that outlives its transaction stops counting as inside it.
const transaction = new AsyncLocalStorage<{ open: boolean }>();

let queriesStarted = 0;

/** How many queries this process has run, so a test can check that a path's count doesn't grow with its input. */
export const queryCount = () => queriesStarted;

// Queries on a connection that has a transaction open become part of it, so another
// request's save could be rolled back with someone else's failure. This gives each
// transaction the connection to itself. Code inside one goes straight through, since
// waiting behind its own transaction would never finish.
function queued(connection: SQL, onClose?: () => void): SQL {
	let tail: Promise<unknown> = Promise.resolve();
	const run = <T>(work: () => PromiseLike<T>): Promise<T> => {
		if (transaction.getStore()?.open) return Promise.resolve(work());
		const result = tail.then(work);
		tail = result.catch(() => {});
		return result;
	};

	// A query only starts once it's awaited or executed, so that's when it joins the queue.
	const queuedQuery = (query: PromiseLike<unknown>) => {
		let started: Promise<unknown> | undefined;
		const start = () => {
			if (!started) {
				queriesStarted += 1;
				started = run(() => query);
			}
			return started;
		};
		const proxy: PromiseLike<unknown> = new Proxy(query, {
			get(target, property) {
				if (
					property === "then" ||
					property === "catch" ||
					property === "finally"
				) {
					return (...args: unknown[]) => {
						const settled = start();
						return Reflect.apply(settled[property], settled, args);
					};
				}
				if (property === "execute") {
					return () => {
						start();
						return proxy;
					};
				}
				const value = Reflect.get(target, property);
				if (typeof value !== "function") return value;
				// .values() and .raw() change the query and return it, so it stays queued.
				return (...args: unknown[]) => {
					const result = Reflect.apply(value, target, args);
					return result === target ? proxy : result;
				};
			},
		});
		return proxy;
	};

	return new Proxy(connection, {
		apply(target, _this, args: unknown[]) {
			const result = Reflect.apply(target, undefined, args);
			// sql`...` is a query, while sql(row) only builds part of one.
			const isTemplate = Array.isArray(args[0]) && "raw" in args[0];
			return isTemplate ? queuedQuery(result) : result;
		},
		get(target, property) {
			const value = Reflect.get(target, property);
			if (property === "begin") {
				return (...args: unknown[]) =>
					run(async () => {
						const store = { open: true };
						try {
							return await transaction.run(
								store,
								() =>
									Reflect.apply(value, target, args) as PromiseLike<unknown>,
							);
						} finally {
							store.open = false;
						}
					});
			}
			if (property === "close") {
				return (...args: unknown[]) => {
					onClose?.();
					return run(
						() => Reflect.apply(value, target, args) as PromiseLike<void>,
					);
				};
			}
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

const connections = new Map<string, SQL>();

// One connection per process. Waiting for a lock blocks this thread, so with several
// connections, a request waiting on another's open transaction would stop that
// transaction from ever finishing. The timeout is for other processes, like a backup.
function connectionTo(path: string) {
	let connection = connections.get(path);
	if (!connection) {
		const raw = new SQL(`sqlite://${path}`);
		raw`PRAGMA busy_timeout = 10000`.execute();
		raw`PRAGMA foreign_keys = ON`.execute();
		// Readers no longer wait for a writer, and a commit needs one sync, not two.
		raw`PRAGMA journal_mode = WAL`.execute();
		const proxy = queued(raw, () => {
			if (connections.get(path) === proxy) {
				connections.delete(path);
			}
		});
		connection = proxy;
		connections.set(path, connection);
	}
	return connection;
}

export class DB {
	public sqlite = connectionTo(databasePath());

	static async close() {
		await Promise.all([...connections.values()].map((sql) => sql.close()));
	}
}

export class Utils {
	public logger;

	constructor() {
		this.logger = new Logger({
			minLevel: Bun.env.NODE_ENV === "production" ? "INFO" : "DEBUG",
		});
	}

	async checksumFile(file: Uint8Array<ArrayBuffer>): Promise<string>;
	async checksumFile(file: BunFile): Promise<string>;

	async checksumFile(file: Uint8Array<ArrayBuffer> | BunFile): Promise<string> {
		if (file instanceof Uint8Array) {
			return createHash("sha256").update(file).digest("hex");
		}
		const data = await file.bytes();
		return this.checksumFile(data);
	}

	toSlug(input: string): string {
		const umlautMap: Record<string, string> = {
			ä: "ae",
			ö: "oe",
			ü: "ue",
			ß: "ss",
			Ä: "Ae",
			Ö: "Oe",
			Ü: "Ue",
		};

		return input
			.replace(/[äöüßÄÖÜ]/g, (char) => umlautMap[char] ?? char)
			.normalize("NFKD")
			.replace(/[\u0300-\u036f]/g, "")
			.toLowerCase()
			.replace(/[^a-z0-9\s_-]/g, "")
			.replace(/[\s-]+/g, "_")
			.replace(/^_+|_+$/g, "");
	}
}

export type tables = {
	schema_migrations: schema_migrations;
	auth_session: auth_session;
	auth_user: auth_user;
	auth_account: auth_account;
	auth_space: auth_space;
	auth_space_member: auth_space_member;
	auth_space_invite: auth_space_invite;
	auth_password_reset: auth_password_reset;
	auth_email_verification: auth_email_verification;
	auth_user_avatar: auth_user_avatar;
	auth_two_factor: auth_two_factor;
	auth_recovery_code: auth_recovery_code;
	auth_two_factor_challenge: auth_two_factor_challenge;
	auth_passkey: auth_passkey;
	auth_passkey_challenge: auth_passkey_challenge;
	api_token: api_token;
	oauth_client: oauth_client;
	oauth_code: oauth_code;
	calendar_feed: calendar_feed;
	activity_logs: activity_logs;
	workspace: workspace;
	project: project;
	project_background: project_background;
	project_counter: project_counter;
	issue: issue;
	issue_relation: issue_relation;
	issue_watcher: issue_watcher;
	issue_key_redirect: issue_key_redirect;
	state: state;
	resolution: resolution;
	state_mover: state_mover;
	state_transition: state_transition;
	state_approval_rule: state_approval_rule;
	state_approver: state_approver;
	issue_approval: issue_approval;
	comment: comment;
	notification: notification;
	notification_preference: notification_preference;
	email_digest: email_digest;
	email_digest_entry: email_digest_entry;
	due_reminder: due_reminder;
	push_subscription: push_subscription;
	attachment: attachment;
	automation_rule: automation_rule;
	automation_run: automation_run;
	automation_schedule: automation_schedule;
	automation_due_fired: automation_due_fired;
	comment_reaction: comment_reaction;
	issue_link: issue_link;
	issue_github_ref: issue_github_ref;
	project_github_repo: project_github_repo;
	import_record: import_record;
	module: module;
	cycle: cycle;
	cycle_snapshot: cycle_snapshot;
	release: release;
	issue_release: issue_release;
	label: label;
	issue_label: issue_label;
	custom_field: custom_field;
	custom_field_value: custom_field_value;
	saved_view: saved_view;
	saved_search: saved_search;
	saved_search_subscription: saved_search_subscription;
	dashboard: dashboard;
	dashboard_gadget: dashboard_gadget;
	dashboard_home: dashboard_home;
	issue_template: issue_template;
	issue_type: issue_type;
	issue_template_label: issue_template_label;
	issue_template_field_value: issue_template_field_value;
	intake_report: intake_report;
	webhook: webhook;
	webhook_delivery: webhook_delivery;
};

export const DEFAULTS = {
	STATE_GROUP_COLORS: STATE_GROUP_COLORS,
	STATE_MOVABLE_BY: STATE_MOVABLE_BY,
	REACTION_EMOJIS: REACTION_EMOJIS,
	ISSUE_TYPES: DEFAULT_ISSUE_TYPES,
	ISSUE_TYPE_KINDS: ISSUE_TYPE_KINDS,
	ISSUE_PRIORITIES: ISSUE_PRIORITIES,
	CUSTOM_FIELD_TYPES: CUSTOM_FIELD_TYPES,
	RELEASE_STATUSES: RELEASE_STATUSES,
	ISSUE_RELEASE_KINDS: ISSUE_RELEASE_KINDS,
	AUTOMATION_TARGETS: AUTOMATION_TARGETS,
	RESOLUTIONS: DEFAULT_RESOLUTIONS,
	REQUIRED_FIELDS: REQUIRED_FIELDS,
};

/** What boards and lists get of an item: no card shows its description. */
export type IssueCard = Omit<tables["issue"], "description">;

export type { ApprovalDecision } from "../types/tables/approval";
export type {
	AutomationAction,
	AutomationActionType,
	AutomationConditions,
	AutomationRelationCondition,
	AutomationRelationTrigger,
	AutomationRuleAction,
	AutomationRunOutcome,
	AutomationTarget,
	AutomationTrigger,
	AutomationTriggerType,
	NotifyAction,
	ScheduledTrigger,
} from "../types/tables/automation";
export type {
	CustomFieldOption,
	CustomFieldType,
	CustomFieldValue,
} from "../types/tables/custom_field";
export type {
	ForgeProvider,
	PullRequestState,
} from "../types/tables/github";
export type { IssuePriority } from "../types/tables/issue";
export type {
	DefaultIssueTypeName,
	IssueTypeKind,
} from "../types/tables/issue_type";
export type {
	IssueReleaseKind,
	ReleaseStatus,
} from "../types/tables/release";
export type {
	RequiredField,
	StateGroup,
	StateMovableBy,
} from "../types/tables/state";
export type {
	WebhookDeliveryStatus,
	WebhookFormat,
} from "../types/tables/webhook";

export type ProjectMember = tables["auth_space_member"] &
	Pick<tables["auth_user"], "fullName" | "displayName" | "image"> & {
		/** Left out for someone reading a public project from outside it. */
		email?: string;
	};
