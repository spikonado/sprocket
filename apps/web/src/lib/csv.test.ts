import { describe, expect, it } from 'vitest';
import { parseCsv } from '$lib/csv';

describe('parseCsv', () => {
	it('keeps delimiters, line breaks, and escaped quotes inside quoted fields', () => {
		const source = '﻿name,note\r\n"Smith, J","said ""hi""\nthen left"\rlast,\n';

		expect(parseCsv(source, ',', 100)).toEqual({
			rows: [
				['name', 'note'],
				['Smith, J', 'said "hi"\nthen left'],
				['last', '']
			],
			truncated: false
		});
	});

	it('splits on the given delimiter and keeps a final row without a newline', () => {
		expect(parseCsv('a\tb,c\n1\t""', '\t', 100).rows).toEqual([
			['a', 'b,c'],
			['1', '']
		]);
	});

	it('stops at the row limit and reports only real truncation', () => {
		expect(parseCsv('a\nb\nc', ',', 2)).toEqual({ rows: [['a'], ['b']], truncated: true });
		expect(parseCsv('a\nb\n', ',', 2)).toEqual({ rows: [['a'], ['b']], truncated: false });
	});
});
