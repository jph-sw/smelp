import {
	Alert02Icon,
	AlertCircleIcon,
	Cancel01Icon,
	CheckmarkCircle02Icon,
	InformationCircleIcon,
	Loading03Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
	Toast,
	ToastAction,
	ToastClose,
	ToastDescription,
	ToastRegion,
	ToastTitle,
	type ToastType,
	toast,
} from "@ui-sdk/react/toast";

const icons: Partial<Record<ToastType, IconSvgElement>> = {
	success: CheckmarkCircle02Icon,
	error: AlertCircleIcon,
	warning: Alert02Icon,
	info: InformationCircleIcon,
	loading: Loading03Icon,
};

function Toaster() {
	return (
		<ToastRegion
			side="bottom"
			align="end"
			className="mb-[env(safe-area-inset-bottom)]"
			data-agent-hidden
		>
			{(item) => {
				const icon = item.type ? icons[item.type] : undefined;
				return (
					<Toast>
						{icon && (
							<HugeiconsIcon
								icon={icon}
								strokeWidth={2}
								data-slot="toast-icon"
								aria-hidden="true"
							/>
						)}
						<div data-slot="toast-content">
							<ToastTitle />
							<ToastDescription />
						</div>
						<ToastAction />
						<ToastClose aria-label="Dismiss">
							<HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} />
						</ToastClose>
					</Toast>
				);
			}}
		</ToastRegion>
	);
}

export { Toaster, toast };
