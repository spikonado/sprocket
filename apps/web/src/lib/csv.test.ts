import { describe, expect, it } from 'vitest';
import { parseCsv } from '$lib/csv';

const LIMITS = { maxRows: 100, maxColumns: 100 };

describe('parseCsv', () => {
	it('keeps delimiters, line breaks, and escaped quotes inside quoted fields', () => {
		const source = '﻿name,note\r\n"Smith, J","said ""hi""\nthen left"\rlast,\n';

		expect(parseCsv(source, ',', LIMITS)).toEqual({
			rows: [
				['name', 'note'],
				['Smith, J', 'said "hi"\nthen left'],
				['last', '']
			],
			truncatedRows: false,
			truncatedColumns: false
		});
	});

	it('splits on the given delimiter and keeps a final row without a newline', () => {
		expect(parseCsv('a\tb,c\n1\t""', '\t', LIMITS).rows).toEqual([
			['a', 'b,c'],
			['1', '']
		]);
	});

	it('stops at the row limit and reports only real truncation', () => {
		const limits = { maxRows: 2, maxColumns: 10 };

		expect(parseCsv('a\nb\nc', ',', limits)).toMatchObject({
			rows: [['a'], ['b']],
			truncatedRows: true
		});
		expect(parseCsv('a\nb\n', ',', limits)).toMatchObject({
			rows: [['a'], ['b']],
			truncatedRows: false
		});
	});

	it('drops fields past the column limit, including quoted ones', () => {
		expect(parseCsv('a,b,"c,d"\n1,2', ',', { maxRows: 10, maxColumns: 2 })).toEqual({
			rows: [
				['a', 'b'],
				['1', '2']
			],
			truncatedRows: false,
			truncatedColumns: true
		});
	});
});
