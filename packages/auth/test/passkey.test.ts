import { describe, expect, test } from "bun:test";
import { knownTransports, relyingParty } from "../src/passkey";

describe("relyingParty", () => {
	test("is the public address's host name", () => {
		expect(relyingParty("https://smelp.example.com", null)).toEqual({
			id: "smelp.example.com",
			origins: ["https://smelp.example.com"],
		});
	});

	test("also accepts the browser's origin on the same host name", () => {
		expect(
			relyingParty("http://localhost:3000", "http://localhost:5173").origins,
		).toEqual(["http://localhost:3000", "http://localhost:5173"]);
	});

	test("ignores origins on any other host, subdomains included", () => {
		for (const origin of [
			"https://evil.example",
			"https://sub.smelp.example.com",
			"not a url",
		]) {
			expect(relyingParty("https://smelp.example.com", origin).origins).toEqual(
				["https://smelp.example.com"],
			);
		}
	});
});

test("knownTransports drops what the library doesn't know", () => {
	expect(knownTransports(["internal", "hybrid", "teleport"])).toEqual([
		"internal",
		"hybrid",
	]);
});
