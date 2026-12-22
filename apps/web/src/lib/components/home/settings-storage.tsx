import { useId, useRef, useState, type ReactNode } from 'react';
import {
	useConvexAuth,
	useMutation,
	useQuery_experimental as useConvexQueryResult
} from 'convex/react';
import { api } from '@convex/_generated/api';
import { PRICING_URL } from '@convex/lib/usageMeters';
import type { RetentionPeriod } from '@convex/lib/threadRetention';
import { convexClientErrorMessage } from '$lib/convex-error';
import {
	formatRetention,
	parseRetentionDraft,
	retentionDraft,
	type RetentionDraft,
	type RetentionUnit
} from '$lib/home/thread-retention';
import { cn } from '$lib/utils';

const unitOptions: ReadonlyArray<{ value: RetentionUnit; label: string }> = [
	{ value: 'day', label: 'Days' },
	{ value: 'week', label: 'Weeks' },
	{ value: 'month', label: 'Months' },
	{ value: 'year', label: 'Years' },
	{ value: 'forever', label: 'Forever' }
];

const FIELD_CLASS =
	'border-border bg-hover-fill text-foreground focus:border-ring h-9 rounded-lg border px-3 text-[13px] outline-none disabled:opacity-50';

function RetentionSetting({
	title,
	description,
	saved,
	max,
	note,
	save
}: {
	title: string;
	description: string;
	saved: RetentionPeriod;
	max: RetentionPeriod;
	note?: ReactNode;
	save: (args: { retention: RetentionPeriod }) => Promise<null>;
}) {
	const id = useId();
	const [draft, setDraft] = useState<RetentionDraft | null>(null);
	const latestDraft = useRef<RetentionDraft | null>(null);
	// Mutations from one client apply in order, so the last requested save is what the server will end with.
	const lastSave = useRef(0);
	const pending = useRef<{ count: number; target: string } | null>(null);
	const [savingCount, setSavingCount] = useState(0);
	const [saveError, setSaveError] = useState<string | null>(null);
	const current = draft ?? retentionDraft(saved);
	const parsed = parseRetentionDraft(current, max);
	const error = 'error' in parsed ? parsed.error : saveError;
	const errorId = error ? `${id}-error` : undefined;

	function isLatest(save: number, target: string) {
		if (save !== lastSave.current) return false;
		const latest = latestDraft.current && parseRetentionDraft(latestDraft.current, max);

		return !!latest && 'period' in latest && formatRetention(latest.period) === target;
	}

	function change(next: RetentionDraft) {
		latestDraft.current = next;
		setDraft(next);
		setSaveError(null);
	}

	function settle(save: number, target: string) {
		if (!isLatest(save, target)) return;
		latestDraft.current = null;
		setDraft(null);
		setSaveError(null);
	}

	async function commit(next: RetentionDraft) {
		const result = parseRetentionDraft(next, max);

		if ('error' in result) return;

		const target = formatRetention(result.period);
		const pendingTarget = pending.current?.target;

		// The pending save settles this draft, or shows its error.
		if (target === pendingTarget) return;

		if (pendingTarget === undefined && target === formatRetention(saved)) {
			return settle(lastSave.current, target);
		}

		const thisSave = ++lastSave.current;
		pending.current = { count: (pending.current?.count ?? 0) + 1, target };
		setSavingCount((count) => count + 1);

		try {
			await save({ retention: result.period });
			settle(thisSave, target);
		} catch (caught) {
			if (isLatest(thisSave, target)) {
				setSaveError(
					(caught instanceof Error && convexClientErrorMessage(caught)) ||
						"Couldn't save this setting. Try again."
				);
			}
		} finally {
			if (pending.current && --pending.current.count === 0) pending.current = null;
			setSavingCount((count) => count - 1);
		}
	}

	return (
		<section className="space-y-2.5 px-3" aria-labelledby={`${id}-title`}>
			<div>
				<h2 id={`${id}-title`} className="text-foreground text-sm">
					{title}
				</h2>
				<p id={`${id}-description`} className="text-muted-foreground mt-0.5 text-[13px]">
					{description}
				</p>
			</div>
			<form
				className="flex items-center gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					void commit(current);
				}}
				// Saving only when focus leaves both fields keeps a count from saving with the old unit.
				onBlur={(event) => {
					if (event.currentTarget.contains(event.relatedTarget)) return;
					void commit(current);
				}}
			>
				{current.unit !== 'forever' && (
					<input
						aria-label={`${title} length`}
						aria-describedby={errorId ? `${id}-description ${errorId}` : `${id}-description`}
						aria-invalid={'error' in parsed}
						inputMode="numeric"
						autoComplete="off"
						value={current.count}
						className={cn(FIELD_CLASS, 'w-20', 'error' in parsed && 'border-destructive')}
						onChange={(event) => change({ ...current, count: event.currentTarget.value })}
					/>
				)}
				<select
					aria-label={`${title} unit`}
					aria-describedby={errorId}
					aria-invalid={'error' in parsed}
					value={current.unit}
					className={FIELD_CLASS}
					onChange={(event) => {
						const { value } = event.currentTarget;
						const unit = unitOptions.find((option) => option.value === value)?.value;

						if (!unit) return;
						const next = { count: current.unit === 'forever' ? '1' : current.count, unit };
						change(next);
						void commit(next);
					}}
				>
					{unitOptions.map((option) => (
						<option
							key={option.value}
							value={option.value}
							disabled={option.value === 'forever' && max !== 'forever'}
						>
							{option.label}
						</option>
					))}
				</select>
				{savingCount > 0 && <span className="text-muted-foreground text-[13px]">Saving…</span>}
			</form>
			{error && (
				<p id={errorId} role="alert" className="text-destructive text-[13px]">
					{error}
				</p>
			)}
			{note && <p className="text-muted-foreground text-[13px]">{note}</p>}
		</section>
	);
}

export default function SettingsStorage() {
	const convexAuth = useConvexAuth();
	const setCloud = useMutation(api.uiPreferences.setCloudThreadRetention);
	const setLocal = useMutation(api.uiPreferences.setLocalThreadRetention);

	const retention = useConvexQueryResult({
		query: api.uiPreferences.getThreadRetention,
		args: convexAuth.isAuthenticated ? {} : 'skip'
	});

	return (
		<section className="flex h-full min-h-0 flex-col overflow-hidden">
			<header className="flex h-12 shrink-0 items-center px-6">
				<h1 className="text-foreground text-[1rem] tracking-[-0.03em]">Storage</h1>
			</header>

			<div className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
				<div className="max-w-xl space-y-8">
					{retention.status === 'success' ? (
						<>
							<RetentionSetting
								title="Cloud backup"
								description="Keep threads backed up in the cloud for this long after their last activity."
								saved={retention.data.cloud}
								max={retention.data.cloudMax}
								note={
									retention.data.cloudMax !== 'forever' && (
										<>
											The Free plan keeps cloud backups for up to{' '}
											{formatRetention(retention.data.cloudMax)}. Paid plans keep them as long as
											you want.{' '}
											<a
												href={PRICING_URL}
												target="_blank"
												rel="noreferrer"
												className="underline underline-offset-2"
											>
												See plans
											</a>
										</>
									)
								}
								save={setCloud}
							/>
							<RetentionSetting
								title="Your machines"
								description="Keep threads on each of your machines for this long after they were last opened there. Threads that expire from the cloud stay readable on a machine until then. Threads you delete are removed from your machines too. This setting applies to all your machines."
								saved={retention.data.local}
								max="forever"
								save={setLocal}
							/>
						</>
					) : retention.status === 'error' ? (
						<p role="alert" className="text-destructive px-3 text-sm">
							Couldn't load your storage settings right now.
						</p>
					) : (
						<p role="status" className="text-muted-foreground px-3 text-sm">
							Loading storage settings...
						</p>
					)}
				</div>
			</div>
		</section>
	);
}
