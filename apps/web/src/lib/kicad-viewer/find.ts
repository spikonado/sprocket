import type { Probe, SearchResult, Selection } from '$lib/kicad-viewer/protocol';
import type { BoardItem, Scene, SchematicItem } from '$lib/kicad-viewer/scene';

const MAX_RESULTS = 50;

/** Each net's items, from one net index per item where 0 is no net. */
export class NetIndex {
	readonly byName = new Map<string, number>();
	readonly members: number[][];

	constructor(
		readonly names: readonly string[],
		readonly itemNets: ArrayLike<number>
	) {
		this.members = names.map(() => []);
		names.forEach((name, net) => net > 0 && this.byName.set(name, net));

		for (let item = 0; item < itemNets.length; item++) {
			if (itemNets[item] > 0) this.members[itemNets[item]]?.push(item);
		}
	}

	netOf(item: number) {
		const net = this.itemNets[item] ?? 0;

		return net > 0 ? (this.names[net] ?? null) : null;
	}

	itemsOf(name: string) {
		const net = this.byName.get(name);

		return net === undefined ? [] : this.members[net];
	}
}

export function boardNets(scene: Extract<Scene, { kind: 'pcb' }>) {
	return new NetIndex(
		scene.meta.nets,
		scene.meta.items.map(({ net }) => net ?? 0)
	);
}

/** A symbol or footprint by its symbol path, else by reference, as KiCad's cross-probing does. */
export function findPart(
	items: readonly (BoardItem | SchematicItem)[],
	path: string | null,
	reference: string | null
) {
	const isPart = (item: BoardItem | SchematicItem) =>
		item.kind === 'footprint' || item.kind === 'symbol';

	const byPath =
		path === null
			? -1
			: items.findIndex((item) => isPart(item) && 'path' in item && item.path === path);

	if (byPath >= 0) return byPath;

	if (reference === null) return null;

	const byReference = items.findIndex(
		(item) => isPart(item) && 'reference' in item && item.reference === reference
	);

	return byReference >= 0 ? byReference : null;
}

/** What a project's other view should select for this selection. */
export function probeFor({ pick, net }: Selection, frame: boolean): Probe {
	const item = pick?.item;
	const part = item?.kind === 'symbol' || item?.kind === 'footprint' ? item : null;

	return {
		path: part?.path ?? null,
		reference: part?.reference ?? null,
		net,
		frame
	};
}

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

/** Symbols or footprints by reference or value and nets by name, exact matches first. */
export function search(
	scene: Scene,
	version: string | null,
	nets: NetIndex | null,
	query: string
): SearchResult[] {
	const needle = query.trim().toLowerCase();

	if (!needle) return [];

	const scored: { score: number; result: SearchResult }[] = [];

	const consider = (texts: string[], result: SearchResult) => {
		const score = Math.min(...texts.map((text) => matchScore(text.toLowerCase(), needle)));

		if (score < Infinity) scored.push({ score, result });
	};

	scene.meta.items.forEach((item, index) => {
		if (item.kind === 'footprint' && item.reference !== undefined) {
			consider([item.reference, item.value ?? ''], {
				label: item.reference,
				detail: item.value ?? '',
				target: { item: index, version }
			});
		} else if (item.kind === 'symbol' && scene.kind === 'schematic' && !isVirtual(item.reference)) {
			const label = item.reference + (item.unit ?? '');

			consider([item.reference, label, item.value], {
				label,
				detail: `${item.value} · ${scene.meta.pages[item.page].name}`,
				target: { item: index, version }
			});
		}
	});

	nets?.names.forEach((name, net) => {
		if (net > 0 && nets.members[net].length > 0) {
			consider([name], { label: name, detail: 'Net', target: { net: name } });
		}
	});

	return scored
		.sort((a, b) => a.score - b.score || naturalOrder(a.result.label, b.result.label))
		.slice(0, MAX_RESULTS)
		.map(({ result }) => result);
}

function matchScore(text: string, needle: string) {
	if (text === needle) return 0;

	if (text.startsWith(needle)) return 1;

	return text.includes(needle) ? 2 : Infinity;
}

/** Power symbols and flags, whose nets the search already lists. */
function isVirtual(reference: string) {
	return reference.startsWith('#');
}
