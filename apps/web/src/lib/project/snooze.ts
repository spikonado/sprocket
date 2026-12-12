const HOUR_MS = 3_600_000;
const EVENING_HOUR = 18;
const MORNING_HOUR = 9;

export type SnoozePreset = { label: string; wakeAt: number };

/** Wall-clock presets use `setDate` and `setHours`, so they stay right across DST changes. */
export function snoozePresets(now = new Date()): SnoozePreset[] {
	const at = (days: number, hour: number) => {
		const date = new Date(now);
		date.setDate(date.getDate() + days);
		date.setHours(hour, 0, 0, 0);

		return date.getTime();
	};

	const daysUntilMonday = (8 - now.getDay()) % 7 || 7;

	return [
		{ label: 'In 1 hour', wakeAt: now.getTime() + HOUR_MS },
		{ label: 'In 3 hours', wakeAt: now.getTime() + 3 * HOUR_MS },
		...(now.getHours() < EVENING_HOUR
			? [{ label: 'This evening', wakeAt: at(0, EVENING_HOUR) }]
			: []),
		{ label: 'Tomorrow', wakeAt: at(1, MORNING_HOUR) },
		{ label: 'Next Monday', wakeAt: at(daysUntilMonday, MORNING_HOUR) }
	];
}

export function formatWakeTime(wakeAt: number): string {
	return new Date(wakeAt).toLocaleString(undefined, {
		weekday: 'short',
		hour: 'numeric',
		minute: '2-digit'
	});
}

export function formatTimeLeft(wakeAt: number, now: number): string {
	const minutes = Math.max(1, Math.ceil((wakeAt - now) / 60_000));

	if (minutes < 60) return `${minutes}m`;

	const hours = Math.round(minutes / 60);

	return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}
