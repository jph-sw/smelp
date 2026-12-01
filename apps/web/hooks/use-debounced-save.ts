import * as React from "react";

/**
 * Debounces saves from an input that changes many times in a row (a colour
 * picker being dragged, a date being typed digit by digit), without losing
 * the last value: a pending save runs on `flush`, when the component unmounts
 * and when the page is hidden, so navigating away right after picking keeps it.
 */
export function useDebouncedSave<T>(save: (value: T) => void, delay = 400) {
	const saveRef = React.useRef(save);
	const pending = React.useRef<{ value: T } | null>(null);
	const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);

	React.useLayoutEffect(() => {
		saveRef.current = save;
	});

	const cancel = React.useCallback(() => {
		clearTimeout(timer.current);
		pending.current = null;
	}, []);

	const flush = React.useCallback(() => {
		const next = pending.current;
		cancel();
		if (next) saveRef.current(next.value);
	}, [cancel]);

	const schedule = React.useCallback(
		(value: T) => {
			pending.current = { value };
			clearTimeout(timer.current);
			timer.current = setTimeout(flush, delay);
		},
		[delay, flush],
	);

	React.useEffect(() => {
		window.addEventListener("pagehide", flush);
		return () => {
			window.removeEventListener("pagehide", flush);
			flush();
		};
	}, [flush]);

	return { schedule, flush, cancel };
}
