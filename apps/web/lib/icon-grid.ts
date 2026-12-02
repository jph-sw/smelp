import {
	byCell,
	createGridFocus,
	definePrimitive,
	type GridCell,
	selects,
} from "@ui-sdk/core";

type IconGridOptions = {
	count?: number;
	cols?: number;
	pageSize?: number;
	onReveal?: (row: number) => void;
};

const NAV_KEYS = [
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"Home",
	"End",
	"mod+Home",
	"mod+End",
	"PageUp",
	"PageDown",
] as const;

// A grid of icons with one tab stop. Only the visible rows are rendered, so
// `onReveal` scrolls a row in before focus moves to it.
const iconGrid = definePrimitive({
	name: "icon-grid",
	options: {
		count: "number",
		cols: "number",
		pageSize: "number",
		onReveal: "callback",
	},
	state: (_options: IconGridOptions) => ({ active: null as GridCell | null }),
	api: (context) => {
		const cols = () => Math.max(1, context.options().cols ?? 1);
		const count = () => context.options().count ?? 0;
		// A new search or column count reshapes the grid, so the tab stop goes
		// back to the first icon instead of a cell that may no longer exist. It's
		// set rather than cleared: cells only re-render when the active cell
		// moves, and they may have rendered before the new count arrived.
		let shape = "";
		const reshape = () => {
			const next = `${count()}:${cols()}`;
			if (next === shape) return;
			shape = next;
			context.store.set({ active: count() > 0 ? { row: 0, col: 0 } : null });
		};
		reshape();
		context.onOptions(reshape);
		return {
			grid: createGridFocus(context, {
				key: "active",
				rows: () => Math.ceil(count() / cols()),
				cols,
				pageSize: () => context.options().pageSize ?? 8,
				disabled: (cell) => cell.row * cols() + cell.col >= count(),
				reveal: (cell) => context.options().onReveal?.(cell.row),
			}),
		};
	},
	slots: (slot) => ({
		root: slot({
			role: "grid",
			keys: { none: "Focus stays on a cell, whose keydown handles them." },
		}),
		row: slot({ role: "row" }),
		// Each cell needs its own `id` so it binds its own element.
		cell: slot<GridCell & { id: string }>({
			props: { id: "string", row: "number", col: "number" },
			role: "gridcell",
			focus: "roving",
			selects: selects({ active: byCell }),
			keys: [...NAV_KEYS],
			attrs: (state, { props, api }) => ({
				tabindex: api.grid.tabIndex(state, props),
			}),
			on: {
				keydown: (event, { api }) => api.grid.keydown(event as KeyboardEvent),
				pointerdown: (event, { api, props }) =>
					api.grid.focus(props, { reason: "item-press", event }),
			},
			bind: (el, { api, props }) => api.grid.bind(el, props),
		}),
	}),
});

export { type IconGridOptions, iconGrid };
