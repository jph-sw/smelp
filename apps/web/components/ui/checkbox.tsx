import {
	CheckboxIndicator,
	Checkbox as CheckboxPrimitive,
} from "@ui-sdk/react/checkbox";
import type * as React from "react";

function Checkbox(props: React.ComponentProps<typeof CheckboxPrimitive>) {
	return (
		<CheckboxPrimitive {...props}>
			<CheckboxIndicator />
		</CheckboxPrimitive>
	);
}

export { Checkbox };
