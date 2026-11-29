import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";

export type Role = "guest" | "member" | "admin";

const ROLE_ITEMS: { label: string; value: Role }[] = [
	{ label: "Guest", value: "guest" },
	{ label: "Member", value: "member" },
	{ label: "Admin", value: "admin" },
];

export function RoleSelect({
	label,
	value,
	onChange,
}: {
	label: string;
	value: string;
	onChange: (role: Role) => void;
}) {
	return (
		<Select
			items={ROLE_ITEMS}
			value={value}
			onValueChange={(next) => next && onChange(next as Role)}
		>
			<SelectTrigger aria-label={label} className="w-24 shrink-0">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{ROLE_ITEMS.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
