import { afterEach, describe, expect, test } from "bun:test";

const { clientIp, rateLimitKey } = await import("../src/lib/client-ip");

describe("rateLimitKey", () => {
	test("keeps an IPv4 address as it is", () => {
		expect(rateLimitKey("203.0.113.5")).toBe("203.0.113.5");
	});

	test("keys IPv6 addresses by their /64", () => {
		const a = rateLimitKey("2001:db8:1:2::1");
		const b = rateLimitKey("2001:0DB8:0001:0002:ffff:ffff:ffff:fffe");
		expect(a).toBe("2001:db8:1:2::/64");
		expect(b).toBe(a);
		expect(rateLimitKey("2001:db8:1:3::1")).not.toBe(a);
	});

	test("handles compressed, bracketed and zoned forms", () => {
		expect(rateLimitKey("::1")).toBe("0:0:0:0::/64");
		expect(rateLimitKey("[2001:db8::7]")).toBe("2001:db8:0:0::/64");
		expect(rateLimitKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
		expect(rateLimitKey("2001:db8:1:2:3:4:192.0.2.1")).toBe(
			"2001:db8:1:2::/64",
		);
	});

	test("keys an IPv4-mapped address as the IPv4 address", () => {
		expect(rateLimitKey("::ffff:203.0.113.5")).toBe("203.0.113.5");
		expect(rateLimitKey("::ffff:cb00:7105")).toBe("203.0.113.5");
	});

	test("leaves anything it can't parse alone", () => {
		expect(rateLimitKey("not:an::ip::x")).toBe("not:an::ip::x");
		expect(rateLimitKey("1:2:3:4:5:6:7:8:9")).toBe("1:2:3:4:5:6:7:8:9");
	});
});

describe("clientIp", () => {
	const request = (forwarded?: string) =>
		new Request("http://localhost/", {
			headers: forwarded ? { "x-forwarded-for": forwarded } : {},
		});

	afterEach(() => {
		delete process.env.TRUST_PROXY;
	});

	test("ignores X-Forwarded-For unless the proxy is trusted", () => {
		expect(clientIp(request("198.51.100.1"), "203.0.113.5")).toBe(
			"203.0.113.5",
		);
	});

	test("uses the last forwarded entry behind a trusted proxy", () => {
		process.env.TRUST_PROXY = "true";
		expect(
			clientIp(request("198.51.100.1, 2001:db8:5:6::9"), "203.0.113.5"),
		).toBe("2001:db8:5:6::/64");
	});

	test("falls back to the socket address when the forwarded entry is blank", () => {
		process.env.TRUST_PROXY = "true";
		expect(clientIp(request("198.51.100.1,  "), "2001:db8::1")).toBe(
			"2001:db8:0:0::/64",
		);
		expect(clientIp(request("   "), "203.0.113.5")).toBe("203.0.113.5");
		expect(clientIp(request("   "), undefined)).toBe("unknown");
	});
});
