import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { cn } from '$lib/utils';
import type { ToolInstall } from '$lib/types/sprocket';
import { SwitchTrack } from './preference-toggle';
import { caughtMessage } from './use-connectors';

export const primaryButtonClass =
	'bg-primary text-primary-foreground inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] transition hover:opacity-90 disabled:opacity-50';

export const secondaryButtonClass =
	'border-border text-foreground hover:bg-hover-fill inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[13px] transition disabled:opacity-50';

export const rowPrimaryButtonClass =
	'bg-primary text-primary-foreground inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12px] transition hover:opacity-90 disabled:opacity-50';

export const rowSecondaryButtonClass =
	'border-border text-foreground hover:bg-hover-fill inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-[12px] transition disabled:opacity-50';

export const inputClass =
	'border-border bg-background text-foreground placeholder:text-muted-foreground focus:border-ring h-9 w-full min-w-0 rounded-lg border px-3 text-[13px] outline-none disabled:opacity-50';

export function useConnectorAction<Key extends string>(name: string) {
	const [pending, setPending] = useState<Key | null>(null);
	const [error, setError] = useState<string | null>(null);

	async function act(key: Key, run: () => Promise<void>) {
		if (pending) return;
		setPending(key);
		setError(null);

		try {
			await run();
		} catch (caught) {
			setError(caughtMessage.parse(caught) || `Couldn't update ${name} on this computer.`);
		} finally {
			setPending(null);
		}
	}

	return { pending, error, act };
}

export function useOnConnected(connected: boolean, onConnected: (() => void) | undefined) {
	const notify = useEffectEvent(() => onConnected?.());
	const canNotify = onConnected !== undefined;

	useEffect(() => {
		if (connected && canNotify) notify();
	}, [connected, canNotify]);
}

function LogoBox({ size, children }: { size: 'sm' | 'lg'; children: ReactNode }) {
	return (
		<span
			className={cn(
				'text-foreground flex shrink-0 items-center justify-center [&>*]:size-full',
				size === 'sm' ? 'size-6' : 'size-9'
			)}
		>
			{children}
		</span>
	);
}

export function ConnectorRow({
	logo,
	name,
	detail,
	actions,
	onOpen
}: {
	logo: ReactNode;
	name: string;
	detail: ReactNode;
	actions?: ReactNode;
	onOpen: () => void;
}) {
	return (
		<li className="@container/connector">
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
				<button
					type="button"
					className="hover:bg-hover-fill focus-visible:ring-ring flex min-w-0 basis-full items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 @min-[26rem]/connector:flex-1 @min-[26rem]/connector:basis-0"
					onClick={onOpen}
				>
					<LogoBox size="sm">{logo}</LogoBox>
					<span className="min-w-0 flex-1">
						<span className="text-foreground block truncate text-[13px]">{name}</span>
						<span className="text-muted-foreground block truncate text-[12px]">{detail}</span>
					</span>
				</button>
				{actions && <div className="ml-auto flex max-w-full items-center gap-3">{actions}</div>}
			</div>
		</li>
	);
}

export type PanelFooter = { info: ReactNode; actions?: ReactNode };

export function ConnectorPanel({
	logo,
	name,
	description,
	actions,
	error,
	footer,
	children
}: {
	logo: ReactNode;
	name: string;
	description: ReactNode;
	actions?: ReactNode;
	error: string | null;
	footer?: PanelFooter;
	children?: ReactNode;
}) {
	return (
		<div className="border-border @container/connector overflow-hidden rounded-xl border">
			<div className="flex flex-wrap items-center gap-3 p-5">
				<LogoBox size="lg">{logo}</LogoBox>
				<div className="min-w-0 flex-1 basis-[calc(100%_-_3rem)] @min-[30rem]/connector:basis-0">
					<h2 className="text-foreground text-[15px]">{name}</h2>
					<div className="text-muted-foreground mt-0.5 text-[12px] leading-5">{description}</div>
				</div>
				{actions && (
					<div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
						{actions}
					</div>
				)}
			</div>

			{error && (
				<p role="alert" className="text-destructive border-border border-t px-5 py-3 text-[12px]">
					{error}
				</p>
			)}

			{children}

			{footer && (
				<div className="border-border bg-hover-fill/40 flex items-center gap-3 border-t px-5 py-2.5">
					<div className="text-muted-foreground min-w-0 flex-1 truncate text-[12px]">
						{footer.info}
					</div>
					{footer.actions}
				</div>
			)}
		</div>
	);
}

export function PanelSection({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="border-border border-t" aria-label={title}>
			<h3 className="text-foreground px-5 pt-3 pb-1 text-[12px] font-medium">{title}</h3>
			{children}
		</section>
	);
}

export function cliFooter({
	name,
	install,
	version,
	checking,
	busy,
	installing,
	onInstall,
	onRefresh
}: {
	name: string;
	install: ToolInstall | undefined;
	version: string | null;
	checking: boolean;
	busy: boolean;
	installing: boolean;
	onInstall: () => void;
	onRefresh: () => void;
}): PanelFooter {
	return {
		info:
			install?.state === 'failed' ? (
				<span className="text-destructive" title={install.error}>
					{install.error}
				</span>
			) : (
				<>
					{name} {version && <span className="font-mono">{version}</span>}
				</>
			),
		actions: (
			<>
				{install && install.state !== 'installed' && (
					<button
						type="button"
						className={rowPrimaryButtonClass}
						disabled={busy || install.state === 'installing'}
						onClick={onInstall}
					>
						{(installing || install.state === 'installing') && (
							<LoaderCircle
								className="size-3 animate-spin motion-reduce:animate-none"
								aria-hidden="true"
							/>
						)}
						{installing || install.state === 'installing' ? 'Installing…' : 'Install'}
					</button>
				)}
				<button
					type="button"
					className={rowSecondaryButtonClass}
					disabled={checking || busy || install?.state === 'installing'}
					onClick={onRefresh}
				>
					<RefreshCw className={cn('size-3', checking && 'animate-spin')} aria-hidden="true" />
					Check again
				</button>
			</>
		)
	};
}

export function Switch({
	label,
	checked,
	disabled,
	onChange
}: {
	label: string;
	checked: boolean;
	disabled: boolean;
	onChange: (checked: boolean) => void;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			disabled={disabled}
			className="focus-visible:ring-ring/60 flex shrink-0 rounded-full outline-none focus-visible:ring-2 disabled:opacity-50"
			onClick={() => onChange(!checked)}
		>
			<SwitchTrack enabled={checked} />
		</button>
	);
}
