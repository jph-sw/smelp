import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import {
	CORSPlugin,
	ResponseHeadersPlugin,
	SimpleCsrfProtectionHandlerPlugin,
} from "@orpc/server/plugins";
import "./lib/automation";
import "./lib/notifications";
import "./lib/webhooks";
import { logRequestError } from "./lib/request-errors";
import { setSecurityHeaders } from "./lib/security-headers";
import { findIssueActivity } from "./routes/activity";
import { findWorkspaceActivity } from "./routes/activity-feed";
import {
	decideIssueApproval,
	findApprovalRules,
	findIssueApprovals,
	setApprovalRule,
} from "./routes/approval";
import {
	deleteAttachment,
	findAttachmentLimits,
	findAttachments,
} from "./routes/attachment";
import {
	createApiToken,
	findApiTokens,
	revokeApiToken,
} from "./routes/auth/api-tokens";
import {
	createCalendarFeed,
	findCalendarFeed,
	removeCalendarFeed,
} from "./routes/auth/calendar-feed";
import { emailDigest, updateEmailDigest } from "./routes/auth/email-digest";
import { me, session } from "./routes/auth/me";
import {
	findLinkedAccounts,
	findSignInOptions,
	setPassword,
	startOidcLink,
	unlinkOidc,
} from "./routes/auth/oidc";
import {
	listPasskeys,
	registerPasskey,
	removePasskey,
	signInWithPasskey,
	startPasskeyRegistration,
	startPasskeySignIn,
} from "./routes/auth/passkeys";
import {
	changePassword,
	previewPasswordReset,
	requestPasswordReset,
	resetPassword,
} from "./routes/auth/password";
import {
	notificationPreferences,
	removeAvatar,
	setAvatar,
	updateNotificationPreferences,
	updateProfile,
} from "./routes/auth/profile";
import {
	pushPublicKey,
	subscribePush,
	unsubscribePush,
} from "./routes/auth/push";
import {
	listSessions,
	revokeOtherSessions,
	revokeSession,
} from "./routes/auth/sessions";
import { signIn } from "./routes/auth/signin";
import { signOut } from "./routes/auth/signout";
import { signUp } from "./routes/auth/signup";
import {
	disableTwoFactor,
	enableTwoFactor,
	regenerateRecoveryCodes,
	startTwoFactorSetup,
	twoFactorStatus,
	verifySignInCode,
} from "./routes/auth/two-factor";
import {
	resendEmailVerification,
	verifyEmail,
} from "./routes/auth/verify-email";
import {
	createAutomationRule,
	deleteAutomationRule,
	findAutomationRules,
	findAutomationRuns,
	setAutomationRuleEnabled,
	updateAutomationRule,
} from "./routes/automation";
import {
	createComment,
	deleteComment,
	findComments,
	setReaction,
	updateComment,
} from "./routes/comment";
import {
	createCustomField,
	deleteCustomField,
	findCustomFields,
	reorderCustomFields,
	updateCustomField,
} from "./routes/custom-field";
import {
	createCycle,
	deleteCycle,
	findCycle,
	findCycleBurnup,
	findCycles,
	moveUnfinishedToCycle,
	updateCycle,
} from "./routes/cycle";
import {
	addGadget,
	arrangeGadgets,
	createDashboard,
	deleteDashboard,
	duplicateDashboard,
	findDashboards,
	getDashboard,
	getHome,
	removeGadget,
	runGadget,
	setHome,
	setWorkspaceHome,
	updateDashboard,
	updateGadget,
} from "./routes/dashboard";
import {
	connectGithubRepo,
	disconnectGithubRepo,
	findGithubRefs,
	listGithubRepos,
	regenerateGithubSecret,
	updateGithubStateRules,
} from "./routes/github";
import {
	applyGithubImport,
	fetchGithubImport,
	previewGithubImport,
} from "./routes/github-import";
import {
	applyGitlabImport,
	fetchGitlabImport,
	previewGitlabImport,
} from "./routes/gitlab-import";
import { findProjectInsights } from "./routes/insights";
import {
	backUpInstanceNow,
	createPasswordReset,
	findInstanceBackups,
	findInstanceStatus,
	findInstanceUsers,
	findInstanceVersion,
	findPublicWorkspaces,
	markEmailVerifiedByAdmin,
	resetTwoFactor,
	sendTestEmail,
	testInstanceOffsiteBackups,
	updateInstance,
	updateInstanceBackups,
	updateInstanceOffsiteBackups,
} from "./routes/instance";
import {
	acceptReport,
	declineReport,
	findReports,
	openReportForm,
	submitReport,
} from "./routes/intake";
import {
	createIssue,
	deleteIssue,
	duplicateIssue,
	findIssue,
	updateIssue,
} from "./routes/issue";
import { bulkDeleteIssues, bulkUpdateIssues } from "./routes/issue-bulk";
import { countIssuesProcedure } from "./routes/issue-counts";
import { moveIssue } from "./routes/issue-move";
import {
	addIssueRelation,
	findIssueRelations,
	removeIssueRelation,
} from "./routes/issue-relation";
import {
	createIssueTemplate,
	deleteIssueTemplate,
	findIssueTemplates,
	updateIssueTemplate,
} from "./routes/issue-template";
import {
	bulkRestoreIssues,
	findTrashedIssues,
	purgeIssue,
	restoreIssue,
} from "./routes/issue-trash";
import {
	findChildIssues,
	findIssues,
	findIssuesByIds,
	findMyDueIssues,
	findMyIssues,
	resolveIssueKeys,
	searchIssues,
} from "./routes/issues";
import { applyJiraImport, previewJiraImport } from "./routes/jira-import";
import {
	createLabel,
	deleteLabel,
	findLabels,
	setIssueLabels,
	updateLabel,
} from "./routes/label";
import { applyLinearImport, previewLinearImport } from "./routes/linear-import";
import { createLink, deleteLink, findLinks, updateLink } from "./routes/link";
import {
	createModule,
	deleteModule,
	findModule,
	findModules,
	updateModule,
} from "./routes/module";
import {
	countUnreadNotifications,
	findNotifications,
	markAllNotificationsRead,
	markIssueNotificationRead,
	markNotificationRead,
} from "./routes/notifications";
import { approveAuthorization, describeAuthorization } from "./routes/oauth";
import {
	archiveProject,
	createProject,
	deleteProject,
	findProject,
	joinProject,
	removeBackground,
	setBackground,
	unarchiveProject,
	updateProject,
} from "./routes/project";
import {
	addProjectMember,
	findAvailableProjectMembers,
	findProjectMembers,
	removeProjectMember,
	updateProjectMemberRole,
} from "./routes/project-members";
import { findProjects } from "./routes/projects";
import {
	createRelease,
	deleteRelease,
	findRelease,
	findReleaseNotes,
	findReleases,
	markReleased,
	reorderReleases,
	updateRelease,
} from "./routes/release";
import {
	createResolution,
	deleteResolution,
	findResolutions,
	reorderResolutions,
	updateResolution,
} from "./routes/resolution";
import {
	createSavedSearch,
	deleteSavedSearch,
	findSavedSearches,
	subscribeSavedSearch,
	unsubscribeSavedSearch,
	updateSavedSearch,
} from "./routes/saved-search";
import {
	createSavedView,
	deleteSavedView,
	findSavedViews,
	updateSavedView,
} from "./routes/saved-view";
import {
	createState,
	deleteState,
	reorderStates,
	updateState,
} from "./routes/state";
import { setStateMovableBy } from "./routes/state-move-permission";
import { setStateRequiredFields } from "./routes/state-required-fields";
import {
	findStateTransitions,
	setStateTransitions,
} from "./routes/state-transitions";
import { findStates } from "./routes/states";
import { addWatcher, findWatchers, setWatching } from "./routes/watchers";
import {
	createWebhook,
	deleteWebhook,
	findWebhookDeliveries,
	findWebhooks,
	redeliverWebhook,
	regenerateWebhookSecret,
	testWebhook,
	updateWebhook,
} from "./routes/webhook";
import {
	createWorkLog,
	deleteWorkLog,
	findWorkLogs,
	updateWorkLog,
} from "./routes/work-log";
import {
	createWorkspace,
	deleteWorkspace,
	findWorkspace,
	updateWorkspace,
} from "./routes/workspace";
import {
	acceptInvite,
	cancelInvite,
	createInvite,
	findInvites,
	previewInvite,
} from "./routes/workspace-invites";
import {
	findWorkspaceMembers,
	leaveWorkspace,
	removeWorkspaceMember,
	updateWorkspaceMemberRole,
} from "./routes/workspace-members";
import { findWorkspaces } from "./routes/workspaces";

export const router = {
	instance: {
		status: findInstanceStatus,
		update: updateInstance,
		users: findInstanceUsers,
		version: findInstanceVersion,
		publicWorkspaces: findPublicWorkspaces,
		createPasswordReset,
		sendTestEmail,
		markEmailVerified: markEmailVerifiedByAdmin,
		resetTwoFactor,
		backups: findInstanceBackups,
		updateBackups: updateInstanceBackups,
		backUpNow: backUpInstanceNow,
		updateOffsiteBackups: updateInstanceOffsiteBackups,
		testOffsiteBackups: testInstanceOffsiteBackups,
	},
	auth: {
		signIn,
		signUp,
		signOut,
		me,
		session,
		signInOptions: findSignInOptions,
		linkedAccounts: findLinkedAccounts,
		unlinkOidc,
		startOidcLink,
		setPassword,
		previewPasswordReset,
		resetPassword,
		requestPasswordReset,
		changePassword,
		updateProfile,
		setAvatar,
		removeAvatar,
		notificationPreferences,
		updateNotificationPreferences,
		emailDigest,
		updateEmailDigest,
		pushPublicKey,
		subscribePush,
		unsubscribePush,
		verifyEmail,
		resendEmailVerification,
		verifySignInCode,
		twoFactor: {
			status: twoFactorStatus,
			startSetup: startTwoFactorSetup,
			enable: enableTwoFactor,
			disable: disableTwoFactor,
			regenerateRecoveryCodes,
		},
		passkeys: {
			list: listPasskeys,
			startRegistration: startPasskeyRegistration,
			register: registerPasskey,
			remove: removePasskey,
			startSignIn: startPasskeySignIn,
			signIn: signInWithPasskey,
		},
		sessions: {
			list: listSessions,
			revoke: revokeSession,
			revokeOthers: revokeOtherSessions,
		},
	},
	apiTokens: {
		find: findApiTokens,
		create: createApiToken,
		revoke: revokeApiToken,
	},
	calendarFeed: {
		find: findCalendarFeed,
		create: createCalendarFeed,
		remove: removeCalendarFeed,
	},
	oauth: {
		describe: describeAuthorization,
		approve: approveAuthorization,
	},
	workspace: {
		find: findWorkspace,
		create: createWorkspace,
		update: updateWorkspace,
		delete: deleteWorkspace,
	},
	workspaceMembers: {
		find: findWorkspaceMembers,
		remove: removeWorkspaceMember,
		updateRole: updateWorkspaceMemberRole,
		leave: leaveWorkspace,
	},
	workspaceInvites: {
		create: createInvite,
		find: findInvites,
		preview: previewInvite,
		cancel: cancelInvite,
		accept: acceptInvite,
	},
	workspaces: {
		find: findWorkspaces,
	},
	projects: {
		find: findProjects,
	},
	project: {
		find: findProject,
		create: createProject,
		delete: deleteProject,
		join: joinProject,
		update: updateProject,
		archive: archiveProject,
		unarchive: unarchiveProject,
		setBackground,
		removeBackground,
	},
	projectMembers: {
		find: findProjectMembers,
		findAvailable: findAvailableProjectMembers,
		add: addProjectMember,
		remove: removeProjectMember,
		updateRole: updateProjectMemberRole,
	},
	issue: {
		find: findIssue,
		create: createIssue,
		update: updateIssue,
		delete: deleteIssue,
		duplicate: duplicateIssue,
		move: moveIssue,
		restore: restoreIssue,
		purge: purgeIssue,
		findTrashed: findTrashedIssues,
		watchers: findWatchers,
		setWatching,
		addWatcher,
		setLabels: setIssueLabels,
	},
	issueRelations: {
		find: findIssueRelations,
		add: addIssueRelation,
		remove: removeIssueRelation,
	},
	issues: {
		find: findIssues,
		findChildren: findChildIssues,
		findByIds: findIssuesByIds,
		findMine: findMyIssues,
		findMyDue: findMyDueIssues,
		search: searchIssues,
		count: countIssuesProcedure,
		resolveKeys: resolveIssueKeys,
		bulkUpdate: bulkUpdateIssues,
		bulkDelete: bulkDeleteIssues,
		bulkRestore: bulkRestoreIssues,
	},
	githubImport: {
		fetch: fetchGithubImport,
		preview: previewGithubImport,
		apply: applyGithubImport,
	},
	gitlabImport: {
		fetch: fetchGitlabImport,
		preview: previewGitlabImport,
		apply: applyGitlabImport,
	},
	jiraImport: {
		preview: previewJiraImport,
		apply: applyJiraImport,
	},
	linearImport: {
		preview: previewLinearImport,
		apply: applyLinearImport,
	},
	links: {
		find: findLinks,
		create: createLink,
		update: updateLink,
		delete: deleteLink,
	},
	workLogs: {
		find: findWorkLogs,
		create: createWorkLog,
		update: updateWorkLog,
		delete: deleteWorkLog,
	},
	githubRepo: {
		list: listGithubRepos,
		connect: connectGithubRepo,
		regenerateSecret: regenerateGithubSecret,
		updateStateRules: updateGithubStateRules,
		disconnect: disconnectGithubRepo,
	},
	githubRefs: {
		find: findGithubRefs,
	},
	automationRules: {
		find: findAutomationRules,
		create: createAutomationRule,
		update: updateAutomationRule,
		setEnabled: setAutomationRuleEnabled,
		delete: deleteAutomationRule,
		runs: findAutomationRuns,
	},
	webhooks: {
		find: findWebhooks,
		create: createWebhook,
		update: updateWebhook,
		regenerateSecret: regenerateWebhookSecret,
		delete: deleteWebhook,
		deliveries: findWebhookDeliveries,
		redeliver: redeliverWebhook,
		test: testWebhook,
	},
	modules: {
		find: findModules,
		get: findModule,
		create: createModule,
		update: updateModule,
		delete: deleteModule,
	},
	releases: {
		find: findReleases,
		get: findRelease,
		notes: findReleaseNotes,
		create: createRelease,
		update: updateRelease,
		reorder: reorderReleases,
		markReleased: markReleased,
		delete: deleteRelease,
	},
	intake: {
		open: openReportForm,
		submit: submitReport,
		find: findReports,
		accept: acceptReport,
		decline: declineReport,
	},
	savedViews: {
		find: findSavedViews,
		create: createSavedView,
		update: updateSavedView,
		delete: deleteSavedView,
	},
	savedSearches: {
		find: findSavedSearches,
		create: createSavedSearch,
		update: updateSavedSearch,
		delete: deleteSavedSearch,
		subscribe: subscribeSavedSearch,
		unsubscribe: unsubscribeSavedSearch,
	},
	dashboards: {
		find: findDashboards,
		get: getDashboard,
		create: createDashboard,
		update: updateDashboard,
		delete: deleteDashboard,
		duplicate: duplicateDashboard,
		home: getHome,
		setHome,
		setWorkspaceHome,
		gadgets: {
			add: addGadget,
			update: updateGadget,
			remove: removeGadget,
			arrange: arrangeGadgets,
			run: runGadget,
		},
	},
	issueTemplates: {
		find: findIssueTemplates,
		create: createIssueTemplate,
		update: updateIssueTemplate,
		delete: deleteIssueTemplate,
	},
	customFields: {
		find: findCustomFields,
		create: createCustomField,
		update: updateCustomField,
		reorder: reorderCustomFields,
		delete: deleteCustomField,
	},
	labels: {
		find: findLabels,
		create: createLabel,
		update: updateLabel,
		delete: deleteLabel,
	},
	comments: {
		find: findComments,
		create: createComment,
		update: updateComment,
		delete: deleteComment,
		setReaction,
	},
	attachments: {
		find: findAttachments,
		limits: findAttachmentLimits,
		delete: deleteAttachment,
	},
	activity: {
		findForIssue: findIssueActivity,
		findWorkspace: findWorkspaceActivity,
	},
	notifications: {
		find: findNotifications,
		countUnread: countUnreadNotifications,
		markRead: markNotificationRead,
		markAllRead: markAllNotificationsRead,
		markReadForIssue: markIssueNotificationRead,
	},
	states: {
		find: findStates,
	},
	stateTransitions: {
		find: findStateTransitions,
		set: setStateTransitions,
	},
	insights: {
		find: findProjectInsights,
	},
	cycles: {
		find: findCycles,
		findOne: findCycle,
		burnup: findCycleBurnup,
		create: createCycle,
		update: updateCycle,
		delete: deleteCycle,
		moveUnfinished: moveUnfinishedToCycle,
	},
	approvals: {
		rules: findApprovalRules,
		setRule: setApprovalRule,
		find: findIssueApprovals,
		decide: decideIssueApproval,
	},
	state: {
		create: createState,
		update: updateState,
		delete: deleteState,
		reorder: reorderStates,
		setMovableBy: setStateMovableBy,
		setRequiredFields: setStateRequiredFields,
	},
	resolutions: {
		find: findResolutions,
		create: createResolution,
		update: updateResolution,
		delete: deleteResolution,
		reorder: reorderResolutions,
	},
};

export type AppRouter = typeof router;

// The web app is same-origin (through the Vite proxy in development), so no
// cross-origin caller is allowed unless it is listed here.
const allowedOrigins = (process.env.CORS_ORIGINS ?? "")
	.split(",")
	.map((origin) => origin.trim())
	.filter(Boolean);

export const handler = new RPCHandler(router, {
	plugins: [
		new CORSPlugin({
			credentials: true,
			origin: (origin) => (allowedOrigins.includes(origin) ? origin : []),
		}),
		new ResponseHeadersPlugin(),
		// A browser form can POST here from a sibling subdomain with the Lax session
		// cookie attached, but it can't set a custom header. A bearer token is never
		// sent on its own, and it overrides the cookie, so those calls are exempt.
		new SimpleCsrfProtectionHandlerPlugin({
			exclude: ({ context }) => context.headers.has("authorization"),
		}),
	],
	// Responses can carry one-time secrets (new API tokens, webhook secrets), so
	// nothing may cache them.
	adapterInterceptors: [
		async ({ next }) => {
			const result = await next();
			if (result.matched) {
				const headers = result.response.headers;
				headers.set("Cache-Control", "no-store");
				setSecurityHeaders(headers);
			}
			return result;
		},
	],
	interceptors: [
		onError((error, { request }) => {
			logRequestError(error, request.url);
		}),
	],
});
