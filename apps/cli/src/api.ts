import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { AppRouter } from "@smelp/api";
import type { Config } from "./config";
import { refreshTokens } from "./oauth";

export type Api = RouterClient<AppRouter>;

export type ApiOptions = {
	/** Called with the renewed login after a refresh, to save it. */
	onRefresh?: (config: Config) => Promise<unknown>;
	fetch?: typeof fetch;
};

function withToken(request: Request, token: string) {
	const headers = new Headers(request.headers);
	headers.set("authorization", `Bearer ${token}`);
	return new Request(request, { headers });
}

/*
  A bearer token is exempt from the API's CSRF check, so no extra header is needed.
  A browser login's access token lasts an hour: on a 401 the client renews it once
  with the refresh token, and calls running at the same time share that renewal,
  because each refresh token works only once.
*/
export function createApi(config: Config, options: ApiOptions = {}): Api {
	const fetchImpl = options.fetch ?? fetch;
	let current = config;
	let refreshing: Promise<boolean> | null = null;

	const refresh = () => {
		refreshing ??= (async () => {
			const { refreshToken, clientId } = current;
			if (!refreshToken || !clientId) return false;
			try {
				const tokens = await refreshTokens(
					current.url,
					{ refreshToken, clientId },
					fetchImpl,
				);
				current = { ...current, ...tokens };
				await options.onRefresh?.(current);
				return true;
			} catch {
				return false;
			}
		})().finally(() => {
			refreshing = null;
		});
		return refreshing;
	};

	const link = new RPCLink({
		url: `${config.url}/rpc`,
		fetch: async (request, init) => {
			const retry = request.clone() as Request;
			const sent = current.token;
			const response = await fetchImpl(withToken(request, sent), init);
			if (response.status !== 401) return response;
			if (current.token === sent && !(await refresh())) return response;
			return fetchImpl(withToken(retry, current.token), init);
		},
	});
	return createORPCClient(link);
}
