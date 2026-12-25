import { Search } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState, type RefObject } from 'react';
import { PropertiesPanel } from '$lib/components/home/viewer-properties';
import type { SceneViewerClient } from '$lib/kicad-viewer/client';
import type { Measurement, SearchResult } from '$lib/kicad-viewer/protocol';
import { VIEWER_PANEL } from '$lib/viewer-3d/toolbar';

type Found = { query: string; items: SearchResult[] };

const NO_RESULTS: Found = { query: '', items: [] };

/** Finds parts and nets in the worker's scene. Picking a result frames it. */
export function ViewerSearch({
	viewer,
	contents,
	placeholder
}: {
	viewer: RefObject<SceneViewerClient | null>;
	/** Changes with each loaded scene and its nets, which the results have to match. */
	contents: unknown;
	placeholder: string;
}) {
	const listId = useId();
	const list = useRef<HTMLUListElement>(null);
	const [query, setQuery] = useState('');
	const [found, setFound] = useState(NO_RESULTS);
	const [active, setActive] = useState(0);
	const latest = useRef('');
	const results = found.items;

	async function change(next: string) {
		setQuery(next);
		latest.current = next;

		const items = (await viewer.current?.search(next)) ?? [];

		if (latest.current !== next) return;
		setFound({ query: next, items });
		setActive(0);
	}

	const refresh = useEffectEvent(() => {
		setFound(NO_RESULTS);

		if (query) void change(query);
	});

	useEffect(() => refresh(), [contents]);

	function choose(result: SearchResult | undefined) {
		// The shown results stay until the next ones arrive, so they can be for an older query.
		if (!result || found.query !== query) return;
		viewer.current?.find(result.target);
		void change('');
	}

	function onKeyDown(event: React.KeyboardEvent) {
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const step = event.key === 'ArrowDown' ? 1 : -1;
			const next = (active + step + results.length) % Math.max(results.length, 1);
			setActive(next);
			list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			choose(results[active]);
		} else if (event.key === 'Escape' && query) {
			event.preventDefault();
			void change('');
		}
	}

	return (
		<div className="relative w-full">
			<label className={`${VIEWER_PANEL} flex items-center gap-1.5 px-2 py-1`}>
				<Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
				<input
					type="search"
					role="combobox"
					aria-label={placeholder}
					aria-expanded={results.length > 0}
					aria-controls={listId}
					aria-activedescendant={results.length > 0 ? `${listId}-${active}` : undefined}
					placeholder={placeholder}
					value={query}
					onChange={(event) => void change(event.target.value)}
					onKeyDown={onKeyDown}
					className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent outline-none"
				/>
			</label>
			{results.length > 0 && (
				<ul
					ref={list}
					id={listId}
					role="listbox"
					aria-label="Results"
					className={`${VIEWER_PANEL} absolute top-full right-0 left-0 z-20 mt-1 max-h-72 overflow-y-auto p-1`}
				>
					{results.map((result, index) => (
						<li
							key={`${result.label}-${index}`}
							id={`${listId}-${index}`}
							role="option"
							aria-selected={index === active}
							onPointerDown={(event) => event.preventDefault()}
							onClick={() => choose(result)}
							onPointerEnter={() => setActive(index)}
							className={`flex cursor-pointer items-baseline gap-2 rounded px-1.5 py-0.5 ${index === active ? 'bg-hover-fill' : ''}`}
						>
							<span className="truncate font-mono">{result.label}</span>
							<span className="text-muted-foreground ml-auto shrink-0 truncate">
								{result.detail}
							</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

/** A highlighted net with no selected item. */
export function NetPanel({
	net,
	className,
	crossProbe,
	onClose
}: {
	net: string;
	className: string;
	crossProbe: { label: string; onClick: () => void } | null | undefined;
	onClose: () => void;
}) {
	return (
		<PropertiesPanel kind="Net" title={net} onClose={onClose} className={className}>
			{crossProbe && <PanelAction label={crossProbe.label} onClick={crossProbe.onClick} />}
		</PropertiesPanel>
	);
}

export function PanelAction({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="hover:bg-hover-fill focus-visible:ring-ring col-span-2 mt-1 rounded border border-current/15 px-2 py-0.5 focus-visible:ring-2 focus-visible:outline-none"
		>
			{label}
		</button>
	);
}

/** The ruler between two snapped points, with lengths in mm. */
export function MeasureOverlay({ measurement }: { measurement: Measurement | null }) {
	if (!measurement) return null;

	const { a, b, dx, dy, distance } = measurement;

	return (
		<>
			<svg className="pointer-events-none absolute inset-0 z-[5] size-full" aria-hidden="true">
				<line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#f59e0b" strokeWidth={1.5} />
				<circle cx={a[0]} cy={a[1]} r={3} fill="#f59e0b" />
				<circle cx={b[0]} cy={b[1]} r={3} fill="#f59e0b" />
			</svg>
			<output
				className={`${VIEWER_PANEL} pointer-events-none absolute z-[5] px-1.5 py-0.5 font-mono whitespace-nowrap`}
				style={{ left: (a[0] + b[0]) / 2 + 8, top: (a[1] + b[1]) / 2 + 8 }}
			>
				{millimeters(distance)}
				<span className="text-muted-foreground">
					{' '}
					· dx {millimeters(dx)} · dy {millimeters(dy)}
				</span>
			</output>
		</>
	);
}

function millimeters(value: number) {
	return `${value.toFixed(3)} mm`;
}
