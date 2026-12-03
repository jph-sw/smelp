import { createMenuController, type MenuController } from "@ui-sdk/react/menu";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	useItemFieldShortcuts,
	useItemShortcuts,
} from "#/hooks/use-item-shortcuts";
import type { CardField, CardFieldMenus } from "./card-field-menus";

const cardSelector = (id: string, state?: string) =>
	`[data-card-id="${CSS.escape(id)}"]${
		state ? `[data-card-state="${CSS.escape(state)}"]` : ""
	}`;

// The list's J, K, Enter, S, A, P, L and I on the board's cards. `order` is
// every card shown, in board order. A card scrolled out of a long column isn't rendered,
// so `pinnedCard` names the card J or K is moving to, for its column to render
// it, and it takes focus once it is.
export function useBoardKeyboard({
	enabled = true,
	order,
	canMove,
	onAssignToMe,
}: {
	enabled?: boolean;
	order: readonly string[];
	canMove: boolean;
	/** Assigns the card to the signed-in user, as I does. */
	onAssignToMe?: (id: string) => void;
}) {
	const [board, boardRef] = useState<HTMLElement | null>(null);
	const lastFocused = useRef<string | null>(null);
	useEffect(() => {
		if (!board) return;
		const remember = (event: FocusEvent) => {
			const card =
				event.target instanceof Element
					? event.target.closest<HTMLElement>("[data-card-id]")
					: null;
			if (card?.dataset.cardId) lastFocused.current = card.dataset.cardId;
		};
		board.addEventListener("focusin", remember);
		return () => board.removeEventListener("focusin", remember);
	}, [board]);
	// The card to focus once it renders, in the state it was moved to, if any.
	const [pending, setPending] = useState<{ id: string; state?: string } | null>(
		null,
	);
	const cardLink = (id: string, state?: string) =>
		board
			?.querySelector(cardSelector(id, state))
			?.querySelector<HTMLAnchorElement>("a") ?? null;
	const focusedCard = () => {
		const active = document.activeElement;
		if (!active || !board?.contains(active)) return null;
		return (
			active.closest<HTMLElement>("[data-card-id]")?.dataset.cardId ?? null
		);
	};
	const focusCard = (id: string) => {
		const link = cardLink(id);
		if (link) {
			setPending(null);
			link.focus();
		} else {
			setPending({ id });
		}
	};
	useLayoutEffect(() => {
		if (!pending) return;
		const link = cardLink(pending.id, pending.state);
		if (link) {
			setPending(null);
			link.focus();
		}
	});

	// Each card's state menu. Opened from here, it hands focus back to the card
	// when it closes, rather than to its menu button.
	const [menus] = useState(() => new Map<string, MenuController>());
	const moveMenu = (id: string) => {
		let menu = menus.get(id);
		if (!menu) {
			menu = createMenuController();
			menus.set(id, menu);
		}
		return menu;
	};
	// The card whose menu S has open.
	const openedByKey = useRef<string | null>(null);
	useItemShortcuts({
		enabled,
		ids: order,
		focusedId: focusedCard,
		lastFocusedId: () => lastFocused.current,
		focus: focusCard,
		isOnLink: () => {
			const id = focusedCard();
			return id !== null && document.activeElement === cardLink(id);
		},
		onState: canMove
			? async (id) => {
					openedByKey.current = id;
					await moveMenu(id).open({ focus: "first" });
					if (openedByKey.current === id) openedByKey.current = null;
				}
			: undefined,
	});

	// The assignee, priority and labels menus, shared by every card. Opened by
	// a key, one shows against the focused card and hands focus back to it.
	const [fieldMenus] = useState<CardFieldMenus>(() => ({
		assignee: createMenuController<string>(),
		priority: createMenuController<string>(),
		labels: createMenuController<string>(),
	}));
	const openField = (field: CardField) => (id: string) => {
		fieldMenus[field].open({
			payload: id,
			anchor: cardLink(id) ?? undefined,
			focus: "first",
		});
	};
	useItemFieldShortcuts({
		enabled: enabled && canMove,
		target: focusedCard,
		subject: "the focused item",
		onAssignee: openField("assignee"),
		onPriority: openField("priority"),
		onLabels: openField("labels"),
		onAssignToMe,
	});

	return {
		boardRef,
		fieldMenus,
		pinnedCard: pending?.id ?? null,
		moveMenu,
		// A card S moved to another state lands in another column, which mounts
		// it afresh, so focus follows it there.
		moved: (id: string, state: string) => {
			if (openedByKey.current !== id) return;
			openedByKey.current = null;
			setPending({ id, state });
		},
	};
}
