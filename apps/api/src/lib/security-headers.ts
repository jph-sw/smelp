import { useSecureCookies } from "./cookies";

// Responses that don't choose their own caching can carry secrets (OAuth tokens,
// MCP answers), so they default to no-store. HSTS follows SECURE_COOKIES, which is
// set only when the instance is served over HTTPS.
export function setSecurityHeaders(headers: Headers) {
	headers.set("X-Content-Type-Options", "nosniff");
	if (useSecureCookies()) {
		headers.set("Strict-Transport-Security", "max-age=31536000");
	}
	if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
}

export function withSecurityHeaders<A extends unknown[]>(
	respond: (...args: A) => Response | Promise<Response>,
) {
	return async (...args: A) => {
		const response = await respond(...args);
		setSecurityHeaders(response.headers);
		return response;
	};
}
