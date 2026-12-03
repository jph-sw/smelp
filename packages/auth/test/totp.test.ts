import { describe, expect, test } from "bun:test";
import {
	generateTotpSecret,
	matchTotpStep,
	totpCode,
	totpStep,
	totpUri,
} from "../src/totp";

// RFC 6238 appendix B: the ASCII secret "12345678901234567890", in base32.
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("totp", () => {
	test("matches the RFC 6238 test vectors (last six digits)", () => {
		expect(totpCode(RFC_SECRET, totpStep(59_000))).toBe("287082");
		expect(totpCode(RFC_SECRET, totpStep(1_111_111_109_000))).toBe("081804");
		expect(totpCode(RFC_SECRET, totpStep(2_000_000_000_000))).toBe("279037");
	});

	test("accepts one step of drift either side, and nothing further", () => {
		const now = 1_700_000_000_000;
		const step = totpStep(now);
		for (const offset of [-1, 0, 1]) {
			const code = totpCode(RFC_SECRET, step + offset);
			expect(matchTotpStep(RFC_SECRET, code, 0, now)).toBe(step + offset);
		}
		expect(
			matchTotpStep(RFC_SECRET, totpCode(RFC_SECRET, step - 2), 0, now),
		).toBeNull();
		expect(
			matchTotpStep(RFC_SECRET, totpCode(RFC_SECRET, step + 2), 0, now),
		).toBeNull();
	});

	test("refuses a code from a step that was already used", () => {
		const now = 1_700_000_000_000;
		const step = totpStep(now);
		const code = totpCode(RFC_SECRET, step);
		expect(matchTotpStep(RFC_SECRET, code, step, now)).toBeNull();
		expect(matchTotpStep(RFC_SECRET, code, step - 1, now)).toBe(step);
	});

	test("refuses anything that isn't six digits", () => {
		expect(matchTotpStep(RFC_SECRET, "12345", 0)).toBeNull();
		expect(matchTotpStep(RFC_SECRET, "abcdef", 0)).toBeNull();
	});

	test("makes 32-character base32 secrets that differ each time", () => {
		const secret = generateTotpSecret();
		expect(secret).toMatch(/^[A-Z2-7]{32}$/);
		expect(generateTotpSecret()).not.toBe(secret);
	});

	test("builds an otpauth URI authenticator apps read", () => {
		const uri = new URL(totpUri("ABC", "smelp", "a@example.test"));
		expect(uri.protocol).toBe("otpauth:");
		expect(uri.host).toBe("totp");
		expect(decodeURIComponent(uri.pathname)).toBe("/smelp:a@example.test");
		expect(uri.searchParams.get("secret")).toBe("ABC");
		expect(uri.searchParams.get("issuer")).toBe("smelp");
	});
});
