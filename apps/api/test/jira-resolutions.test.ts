import { describe, expect, test } from "bun:test";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { parseJiraCsv } = await import("../src/lib/jira-csv");
const { buildJiraPlan } = await import("../src/lib/jira-plan");

const csv = [
	"Summary,Issue key,Issue id,Issue Type,Status,Resolution,Project key,Project name",
	"Shipped,ABC-1,1,Task,Done,Done,ABC,Alpha",
	"Copy,ABC-2,2,Bug,Won't Do,Duplicate,ABC,Alpha",
	"Odd one,ABC-3,3,Bug,Closed,Works as Designed,ABC,Alpha",
	"Still open,ABC-4,4,Task,To Do,Unresolved,ABC,Alpha",
].join("\n");

describe("a Jira import's resolutions", () => {
	const plan = buildJiraPlan(
		parseJiraCsv(csv),
		{},
		{
			importerId: "importer",
			workspaceId: "ws",
			takenIds: new Set(),
			importedKeys: new Set(),
			candidates: [],
			now: Date.UTC(2026, 11, 1),
		},
	);
	const [project] = plan.projects;
	if (!project) throw new Error("Expected a project");
	const nameOf = (key: string) => {
		const issue = project.issues.find((item) => item.id.endsWith(key));
		return (
			project.resolutions.find((r) => r.id === issue?.resolutionId)?.name ??
			null
		);
	};

	test("closed items take the Resolution column, made when missing", () => {
		expect(project.resolutions.map((r) => r.name)).toEqual([
			"Done",
			"Won't do",
			"Duplicate",
			"Cannot reproduce",
			"Works as Designed",
		]);
		expect(nameOf("-1")).toBe("Done");
		expect(nameOf("-2")).toBe("Duplicate");
		expect(nameOf("-3")).toBe("Works as Designed");
	});

	test("open items get none, and the footer no longer repeats it", () => {
		expect(nameOf("-4")).toBeNull();
		for (const issue of project.issues) {
			expect(issue.description).not.toContain("Resolution:");
		}
	});
});
