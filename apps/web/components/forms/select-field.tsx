import { useFieldContext } from "#/hooks/form-context";
import { Field, FieldError, FieldLabel } from "../ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectItemIcon,
	SelectTrigger,
	SelectValueWithIcon,
} from "../ui/select";

export default function SelectField({
	label,
	items,
	className,
	emptyValue,
	onChange,
}: {
	label: string;
	items: { label: string; value: string; icon?: React.ReactNode }[];
	className?: React.ComponentProps<"select">["className"];
	/** What the field shows, and stands for, while it holds no value. */
	emptyValue?: string;
	/** Runs after the field takes a value the user picked. */
	onChange?: (value: string) => void;
}) {
	const field = useFieldContext();
	const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid;
	const value = (field.state.value as string) || emptyValue;

	return (
		<Field className={className} invalid={isInvalid}>
			<FieldLabel>{label}</FieldLabel>
			<Select
				items={items}
				value={value}
				onValueChange={(value) => {
					field.handleChange(value);
					onChange?.(value as string);
				}}
			>
				<SelectTrigger className="w-full">
					<SelectValueWithIcon
						icon={items.find((item) => item.value === value)?.icon}
					/>
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.icon && <SelectItemIcon>{item.icon}</SelectItemIcon>}
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{isInvalid && <FieldError errors={field.state.meta.errors} />}
		</Field>
	);
}
