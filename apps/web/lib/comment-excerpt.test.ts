import { describe, expect, test } from "bun:test";
import { commentExcerpt } from "./comment-excerpt";

const names = new Map([["user12345678", "Ada"]]);

describe("commentExcerpt", () => {
	test("reads mentions by current name and drops Markdown", () => {
		expect(
			commentExcerpt(
				"## Heads up\n\n@[Old name](user:user12345678) see **this** [spec](https://x.test) and `code`\n\n- one\n- two\n![shot](/api/attachments/a)",
				names,
			),
		).toBe("Heads up @Ada see this spec and code one two");
	});

	test("keeps the typed name of someone who isn't a member", () => {
		expect(commentExcerpt("@[Bob](user:other1234567)", names)).toBe("@Bob");
	});

	test("cuts a long comment short", () => {
		const excerpt = commentExcerpt("word ".repeat(100), names);
		expect(excerpt).toHaveLength(200);
		expect(excerpt.endsWith("…")).toBe(true);
	});
});
