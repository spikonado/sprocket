import { expect, it } from 'vitest';
import { findPart } from './find';
import type { BoardItem } from './scene';

const footprint = (reference: string, path?: string): BoardItem => ({
	kind: 'footprint',
	parent: null,
	layer: 'F.Cu',
	net: null,
	reference,
	path,
	bbox: [0, 0, 1, 1]
});

const items = [footprint('U1', '/sheet/unit-a'), footprint('R1', '/sheet/r1')];

// A multi-unit symbol's footprint keeps one unit's path, so the other units match by reference.
it('finds a footprint by symbol path, then by reference', () => {
	expect(findPart(items, '/sheet/r1', 'R9')).toBe(1);
	expect(findPart(items, '/sheet/unit-b', 'U1')).toBe(0);
	expect(findPart(items, '/elsewhere', 'U7')).toBeNull();
});
