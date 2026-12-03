const configured = () => process.env.APP_URL?.trim() || undefined;

// Behind a proxy that handles HTTPS, Bun only sees plain HTTP, so the scheme
// people used comes from the proxy. Only a trusted proxy's word counts.
function forwardedScheme(headers: Headers) {
	if (process.env.TRUST_PROXY !== "true") return undefined;
	const scheme = headers
		.get("x-forwarded-proto")
		?.split(",")[0]
		?.trim()
		.toLowerCase();
	return scheme === "https" || scheme === "http" ? scheme : undefined;
}

/** This install's public address, with no trailing slash. */
export function appUrl(request: Request) {
	const url = new URL(request.url);
	const scheme =
		forwardedScheme(request.headers) ?? url.protocol.replace(/:$/, "");
	return (configured() ?? `${scheme}://${url.host}`).replace(/\/+$/, "");
}

/** appUrl for code that only has the request's headers, like an oRPC procedure. */
export function appUrlFromHeaders(headers: Headers) {
	// Bun serves plain HTTP here, so this is the origin request.url has on /mcp.
	const scheme = forwardedScheme(headers) ?? "http";
	const host = headers.get("host") ?? "localhost";
	return (configured() ?? `${scheme}://${host}`).replace(/\/+$/, "");
}

/** appUrl for work that runs outside any request, given the address last seen. */
export function appUrlOutsideRequest(lastSeen: string | null) {
	return (configured() ?? lastSeen ?? "http://localhost").replace(/\/+$/, "");
}
