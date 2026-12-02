import type { CameraQuaternion, ViewPreset } from '$lib/viewer-3d/viewport';

type AxisDef = {
	id: ViewPreset;
	label: string;
	title: string;
	vec: [number, number, number];
	color: string;
	positive: boolean;
};

const AXES: AxisDef[] = [
	{
		id: 'right',
		label: 'X',
		title: 'Right (+X)',
		vec: [1, 0, 0],
		color: '#e05252',
		positive: true
	},
	{
		id: 'left',
		label: '−X',
		title: 'Left (−X)',
		vec: [-1, 0, 0],
		color: '#e05252',
		positive: false
	},
	{ id: 'top', label: 'Y', title: 'Top (+Y)', vec: [0, 1, 0], color: '#46a758', positive: true },
	{
		id: 'bottom',
		label: '−Y',
		title: 'Bottom (−Y)',
		vec: [0, -1, 0],
		color: '#46a758',
		positive: false
	},
	{
		id: 'front',
		label: 'Z',
		title: 'Front (+Z)',
		vec: [0, 0, 1],
		color: '#4a8fe7',
		positive: true
	},
	{
		id: 'back',
		label: '−Z',
		title: 'Back (−Z)',
		vec: [0, 0, -1],
		color: '#4a8fe7',
		positive: false
	}
];

/** Rotates `v` by the inverse of unit quaternion `q` (world space -> camera space). */
function rotateByInverseQuaternion(
	[vx, vy, vz]: [number, number, number],
	[qx, qy, qz, qw]: CameraQuaternion
): [number, number, number] {
	// Inverse of unit quaternion is (-qx, -qy, -qz, qw).
	const ix = -qx;
	const iy = -qy;
	const iz = -qz;
	const tx = 2 * (iy * vz - iz * vy);
	const ty = 2 * (iz * vx - ix * vz);
	const tz = 2 * (ix * vy - iy * vx);

	return [
		vx + qw * tx + (iy * tz - iz * ty),
		vy + qw * ty + (iz * tx - ix * tz),
		vz + qw * tz + (ix * ty - iy * tx)
	];
}

/**
 * Interactive 3D-projected SVG orientation triad.
 * Clicking any axis snaps smoothly to that orthographic view; clicking the center resets to Iso.
 */
export default function OrientationGizmo({
	quaternion,
	onSelectView,
	compact = false,
	zUpLabels = false
}: {
	quaternion: CameraQuaternion;
	onSelectView: (preset: ViewPreset) => void;
	compact?: boolean;
	/** Show CAD Z-up labels (Y->Z, Z->−Y) when the model was rotated from Z-up into Y-up. */
	zUpLabels?: boolean;
}) {
	const size = compact ? 64 : 76;
	const center = size / 2;
	const radius = compact ? 22 : 26;
	const nodeR = compact ? 7.5 : 8.5;

	const projected = AXES.map((axis) => {
		const [x, y, z] = rotateByInverseQuaternion(axis.vec, quaternion);
		let label = axis.label;
		let title = axis.title;
		let color = axis.color;

		if (zUpLabels) {
			if (axis.id === 'top') {
				label = 'Z';
				title = 'Top (+Z)';
				color = '#4a8fe7';
			} else if (axis.id === 'bottom') {
				label = '−Z';
				title = 'Bottom (−Z)';
				color = '#4a8fe7';
			} else if (axis.id === 'front') {
				label = '−Y';
				title = 'Front (−Y)';
				color = '#46a758';
			} else if (axis.id === 'back') {
				label = 'Y';
				title = 'Back (+Y)';
				color = '#46a758';
			}
		}

		return {
			...axis,
			label,
			title,
			color,
			sx: center + x * radius,
			sy: center - y * radius,
			depth: z
		};
	}).sort((a, b) => a.depth - b.depth);

	function handlePresetKeyDown(event: React.KeyboardEvent, preset: ViewPreset) {
		if (event.key !== 'Enter' && event.key !== ' ') return;

		event.preventDefault();
		event.stopPropagation();
		onSelectView(preset);
	}

	function handleAxisClick(axisId: ViewPreset, depth: number) {
		if (axisId !== 'iso' && depth > 0.98) {
			onSelectView(OPPOSITE_PRESET[axisId]);

			return;
		}

		onSelectView(axisId);
	}

	return (
		<div
			className="select-none"
			style={{ width: size, height: size }}
			role="group"
			aria-label="Camera orientation"
		>
			<svg
				viewBox={`0 0 ${size} ${size}`}
				width={size}
				height={size}
				className="overflow-visible drop-shadow-xs"
			>
				<circle
					cx={center}
					cy={center}
					r={radius + nodeR + 2}
					role="button"
					tabIndex={0}
					aria-label="Isometric view"
					className="fill-background/55 stroke-hairline/70 hover:fill-background/80 focus-visible:stroke-ring cursor-pointer transition-colors focus-visible:outline-none"
					strokeWidth={1}
					onClick={() => onSelectView('iso')}
					onKeyDown={(event) => handlePresetKeyDown(event, 'iso')}
				>
					<title>Isometric view</title>
				</circle>
				{projected.map((axis) => {
					const front = axis.depth >= -0.1;
					const opacity = front ? 1 : 0.48;

					return (
						<g
							key={axis.id}
							role="button"
							tabIndex={0}
							aria-label={axis.title}
							className="[&:focus-visible_circle]:stroke-ring cursor-pointer focus-visible:outline-none [&:focus-visible_circle]:stroke-2"
							style={{ opacity }}
							onClick={(event) => {
								event.stopPropagation();
								handleAxisClick(axis.id, axis.depth);
							}}
							onKeyDown={(event) => handlePresetKeyDown(event, axis.id)}
						>
							<title>{axis.title}</title>
							{axis.positive && (
								<line
									x1={center}
									y1={center}
									x2={axis.sx}
									y2={axis.sy}
									stroke={axis.color}
									strokeWidth={1.6}
									strokeLinecap="round"
									className="pointer-events-none"
								/>
							)}
							<circle
								cx={axis.sx}
								cy={axis.sy}
								r={axis.positive ? nodeR : nodeR * 0.72}
								fill={axis.positive ? axis.color : 'var(--background)'}
								stroke={axis.color}
								strokeWidth={axis.positive ? 0 : 1.4}
							/>
							{axis.positive && (
								<text
									x={axis.sx}
									y={axis.sy}
									textAnchor="middle"
									dominantBaseline="central"
									fill="#ffffff"
									fontSize={compact ? 8.5 : 9.5}
									fontWeight={600}
									className="pointer-events-none font-mono"
								>
									{axis.label}
								</text>
							)}
						</g>
					);
				})}
			</svg>
		</div>
	);
}

const OPPOSITE_PRESET: Record<Exclude<ViewPreset, 'iso'>, ViewPreset> = {
	right: 'left',
	left: 'right',
	top: 'bottom',
	bottom: 'top',
	front: 'back',
	back: 'front'
};
