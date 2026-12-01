import { useDebouncedSave } from "#/hooks/use-debounced-save";

export const COLOR_INPUT =
	"size-7 shrink-0 cursor-pointer rounded-md pointer-coarse:size-11 border border-input bg-transparent p-0.5";

/** A colour swatch that saves while the picker is used, not when it loses focus. */
export function ColorSetting({
	label,
	value,
	onSave,
}: {
	label: string;
	value: string;
	onSave: (color: string) => void;
}) {
	const { schedule, flush } = useDebouncedSave((next: string) => {
		if (next !== value) onSave(next);
	});

	return (
		<input
			type="color"
			aria-label={label}
			className={COLOR_INPUT}
			defaultValue={value}
			onChange={(event) => schedule(event.target.value)}
			onBlur={flush}
		/>
	);
}
