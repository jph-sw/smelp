export type DonutSegment = {
	key: string;
	label: string;
	value: number;
	color: string;
	onSelect?: () => void;
};

const SIZE = 120;
const RADIUS = 52;
const THICKNESS = 18;
// The surface gap between neighbouring segments, in px along the ring.
const GAP = 2;

/**
 * A ring of segments sized by value. It's drawn for the eye only: callers put
 * every segment's name and number in a legend beside it, which is also what a
 * screen reader or keyboard reaches.
 */
export function Donut({
	segments,
	total,
	caption,
}: {
	segments: DonutSegment[];
	total: number;
	/** The word under the total in the middle, like "items". */
	caption: string;
}) {
	const circumference = 2 * Math.PI * RADIUS;
	const sum = segments.reduce((all, s) => all + s.value, 0) || 1;
	const gap = segments.filter((s) => s.value > 0).length > 1 ? GAP : 0;
	let offset = 0;
	return (
		<svg
			viewBox={`0 0 ${SIZE} ${SIZE}`}
			className="size-32 shrink-0"
			aria-hidden="true"
		>
			<g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
				{segments.map((segment) => {
					const length = (segment.value / sum) * circumference;
					const dash = Math.max(length - gap, 0.5);
					const start = offset;
					offset += length;
					return (
						// biome-ignore lint/a11y/noStaticElementInteractions: the legend holds the same action for keyboards and screen readers
						// biome-ignore lint/a11y/useKeyWithClickEvents: as above
						<circle
							key={segment.key}
							cx={SIZE / 2}
							cy={SIZE / 2}
							r={RADIUS}
							fill="none"
							stroke={segment.color}
							strokeWidth={THICKNESS}
							strokeDasharray={`${dash} ${circumference - dash}`}
							strokeDashoffset={-start}
							className={
								segment.onSelect
									? "cursor-pointer transition-opacity hover:opacity-80"
									: undefined
							}
							onClick={segment.onSelect}
						>
							<title>{`${segment.label}: ${segment.value}`}</title>
						</circle>
					);
				})}
			</g>
			<text
				x="50%"
				y="48%"
				textAnchor="middle"
				dominantBaseline="middle"
				className="fill-foreground text-[22px] font-semibold tabular-nums"
			>
				{total}
			</text>
			<text
				x="50%"
				y="64%"
				textAnchor="middle"
				dominantBaseline="middle"
				className="fill-muted-foreground text-[10px]"
			>
				{caption}
			</text>
		</svg>
	);
}
