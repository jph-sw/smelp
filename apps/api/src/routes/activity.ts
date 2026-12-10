import {
	type CustomFieldType,
	DB,
	type ForgeProvider,
	type tables,
} from "@smelp/db";
import * as v from "valibot";
import { readableProjectIds, requireIssueRead } from "../lib/access";
import { base } from "../orpc";

const sql = new DB().sqlite;

type ActivityRow = Pick<
	tables["activity_logs"],
	"id" | "action" | "field" | "oldValue" | "newValue" | "createdAt"
> & {
	actorName: string | null;
	oldName: string | null;
	newName: string | null;
	/** The forge a pull request event came from; null for GitHub's older ones. */
	provider: ForgeProvider | null;
	relatedId: string | null;
	relatedProjectId: string | null;
	/** For custom field changes: the field as it was named and typed then. */
	fieldName: string | null;
	fieldType: CustomFieldType | null;
	/** "moved" when a move to another project dropped the value. */
	reason: string | null;
	/** For an approver's decision: why they declined. */
	comment: string | null;
};

export const findIssueActivity = base
	.input(v.object({ issueId: v.string() }))
	.handler(async ({ input, context }) => {
		const { issue, viewer } = await requireIssueRead(
			context.headers,
			input.issueId,
		);

		const rows = (await sql`
			SELECT
				activity_logs.id,
				activity_logs.action,
				activity_logs.field,
				activity_logs.oldValue,
				activity_logs.newValue,
				activity_logs.createdAt,
				json_extract(activity_logs.metadata, '$.oldName') AS oldName,
				json_extract(activity_logs.metadata, '$.newName') AS newName,
				json_extract(activity_logs.metadata, '$.provider') AS provider,
				json_extract(activity_logs.metadata, '$.fieldName') AS fieldName,
				json_extract(activity_logs.metadata, '$.fieldType') AS fieldType,
				json_extract(activity_logs.metadata, '$.reason') AS reason,
				json_extract(activity_logs.metadata, '$.comment') AS comment,
				related.id AS relatedId,
				related.projectId AS relatedProjectId,
				-- Events from a forge have no smelp actor, only the forge login, and
				-- changes an automation rule made read as the rule.
				COALESCE(
					auth_user.displayName,
					json_extract(activity_logs.metadata, '$.githubLogin'),
					'Automation: ' || json_extract(activity_logs.metadata, '$.automation.ruleName')
				) AS actorName
			FROM activity_logs
			LEFT JOIN auth_user ON auth_user.id = activity_logs.actorId
			LEFT JOIN issue related
				ON related.id = json_extract(activity_logs.metadata, '$.relatedId')
				AND related.deletedAt IS NULL
			WHERE activity_logs.entityType = 'issue'
				AND activity_logs.entityId = ${issue.id}
			ORDER BY activity_logs.createdAt ASC, activity_logs.rowid ASC
		`) as ActivityRow[];

		// The related item's id only shows to people who can read its project.
		const readable = await readableProjectIds(
			viewer,
			rows.flatMap((row) =>
				row.relatedProjectId === null ? [] : [row.relatedProjectId],
			),
		);
		return rows.map(({ relatedProjectId, ...entry }) =>
			relatedProjectId !== null && !readable.has(relatedProjectId)
				? { ...entry, relatedId: null }
				: entry,
		);
	});
