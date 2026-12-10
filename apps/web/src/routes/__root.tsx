import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { ErrorPage } from "#/components/error-page";
import { CreateIssueDialog } from "#/components/issue/create-issue-dialog";
import { ResolutionDialog } from "#/components/issue/resolution";
import { RootNotFoundPage } from "#/components/not-found-page";
import { Toaster } from "#/components/ui/toast";
import { RequiredFieldsDialog } from "#/components/workflow/required-fields-dialog";
import { type AuthUser, currentUserQueryOptions } from "../../lib/auth";

export const Route = createRootRouteWithContext<{
	queryClient: QueryClient;
	user: AuthUser | null;
}>()({
	beforeLoad: async ({ context }) => {
		const user = await context.queryClient.ensureQueryData(
			currentUserQueryOptions,
		);
		return { user };
	},
	errorComponent: ErrorPage,
	notFoundComponent: RootNotFoundPage,
	component: () => (
		<>
			<Toaster />
			<CreateIssueDialog />
			<RequiredFieldsDialog />
			<ResolutionDialog />
			<Outlet />
		</>
	),
});
