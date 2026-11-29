import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { SimpleCsrfProtectionLinkPlugin } from "@orpc/client/plugins";
import type { RouterClient } from "@orpc/server";
import type { AppRouter } from "@smelp/api";

const link = new RPCLink({
	url: `${window.location.origin}/rpc`,
	fetch: (request, init) =>
		globalThis.fetch(request, { ...init, credentials: "include" }),
	plugins: [new SimpleCsrfProtectionLinkPlugin()],
});

export const orpc: RouterClient<AppRouter> = createORPCClient(link);
