import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

export function ConfirmButton({
	label,
	title,
	description,
	confirmLabel,
	buttonLabel,
	pendingAnnouncement,
	disabled,
	onConfirm,
}: {
	label?: string;
	title: string;
	description: string;
	confirmLabel: string;
	buttonLabel: string;
	/** What screen readers hear while a slow confirm runs, like "Deleting token". */
	pendingAnnouncement?: string;
	disabled?: boolean;
	/**
	 * Return the work's Promise to keep the dialog open and busy until it
	 * settles. A rejection still closes it, so report the failure yourself, the
	 * way a mutation's onError does.
	 */
	onConfirm: () => unknown;
}) {
	return (
		<AlertDialog pendingAnnouncement={pendingAnnouncement}>
			<AlertDialogTrigger
				aria-label={label}
				render={<Button variant="ghost" size="sm" className="shrink-0" />}
			>
				{buttonLabel}
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle className="[overflow-wrap:anywhere]">
						{title}
					</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={disabled}
						action={() => Promise.resolve(onConfirm()).catch(() => {})}
					>
						{confirmLabel}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
