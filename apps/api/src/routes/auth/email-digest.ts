import * as v from "valibot";
import { requireSession } from "../../lib/access";
import {
	changeDigestSettings,
	digestSettingsFor,
	isTimeZone,
} from "../../lib/email-digest";
import { base } from "../../orpc";

export const emailDigest = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	return digestSettingsFor(session.userId);
});

export const updateEmailDigest = base
	.input(
		v.object({
			frequency: v.picklist(["immediately", "daily", "weekly"]),
			hour: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(23)),
			weekday: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(6)),
			timeZone: v.pipe(
				v.string(),
				v.maxLength(100),
				v.check(isTimeZone, "Unknown time zone"),
			),
			mentionsImmediate: v.boolean(),
		}),
	)
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		return changeDigestSettings(session.userId, input);
	});
