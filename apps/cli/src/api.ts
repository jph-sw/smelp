import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { AppRouter } from "@smelp/api";
import type { Config } from "./config";

export type Api = RouterClient<AppRouter>;

// A bearer token is exempt from the API's CSRF check, so no extra header is needed.
export function createApi({ url, token }: Config): Api {
	const link = new RPCLink({
		url: `${url}/rpc`,
		headers: { authorization: `Bearer ${token}` },
	});
	return createORPCClient(link);
}
