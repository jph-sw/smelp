// Rate limits are keyed on what this returns. One IPv6 subscriber usually holds a
// whole /64 and can pick any address in it, so IPv6 clients are keyed by their /64.
export function rateLimitKey(address: string): string {
	const ip = address.trim().replace(/^\[|\]$/g, "");
	if (!ip.includes(":")) return ip;

	const hextets = expandIpv6(ip);
	if (!hextets) return ip;
	// An IPv4 client seen on a dual-stack socket, like ::ffff:203.0.113.5.
	if (hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff) {
		const [high = 0, low = 0] = hextets.slice(6);
		return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
	}
	return `${hextets
		.slice(0, 4)
		.map((h) => h.toString(16))
		.join(":")}::/64`;
}

function expandIpv6(address: string): number[] | undefined {
	let ip = address.split("%")[0] ?? "";
	const v4 = ip.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (v4) {
		const octets = v4.slice(1).map(Number);
		if (octets.some((o) => o > 255)) return undefined;
		const [a = 0, b = 0, c = 0, d = 0] = octets;
		ip = `${ip.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}

	const halves = ip.split("::");
	if (halves.length > 2) return undefined;
	const parse = (part: string | undefined) =>
		part
			? part
					.split(":")
					.map((h) =>
						/^[0-9a-f]{1,4}$/i.test(h) ? Number.parseInt(h, 16) : Number.NaN,
					)
			: [];
	const head = parse(halves[0]);
	const tail = parse(halves[1]);
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;

	const hextets = [...head, ...new Array<number>(missing).fill(0), ...tail];
	return hextets.some(Number.isNaN) ? undefined : hextets;
}

// Only trust X-Forwarded-For behind a proxy that sets it; otherwise anyone can
// spoof it. A trusted proxy appends the address it saw, so the last entry is real.
export function clientIp(
	request: Request,
	socketAddress: string | undefined,
): string {
	if (process.env.TRUST_PROXY === "true") {
		const forwarded = request.headers
			.get("x-forwarded-for")
			?.split(",")
			.at(-1)
			?.trim();
		if (forwarded) return rateLimitKey(forwarded);
	}
	return socketAddress ? rateLimitKey(socketAddress) : "unknown";
}
