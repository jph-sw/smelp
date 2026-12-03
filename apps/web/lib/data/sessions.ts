import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export const sessionsQueryOptions = queryOptions({
	queryKey: ["sessions"],
	queryFn: () => orpc.auth.sessions.list(),
});

export const revokeSession = ({ id }: { id: string }) =>
	orpc.auth.sessions.revoke({ id });

export const revokeOtherSessions = () => orpc.auth.sessions.revokeOthers();
