import { encode } from 'uqr';
import { cn } from '$lib/utils';

export default function QrCode({
	value,
	label,
	className
}: {
	value: string;
	label: string;
	className?: string;
}) {
	const { data } = encode(value, { ecc: 'M', border: 2 });

	const path = data
		.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])))
		.join('');

	return (
		<svg
			role="img"
			aria-label={label}
			viewBox={`0 0 ${data.length} ${data.length}`}
			className={cn('rounded-lg bg-white [shape-rendering:crispEdges]', className)}
		>
			<path d={path} fill="black" />
		</svg>
	);
}
