export type CsvTable = {
	rows: string[][];
	/** True when the source has more rows than `maxRows`. */
	truncated: boolean;
};

/**
 * Parses RFC 4180 delimited text: quoted fields may hold delimiters, line breaks, and `""`
 * escapes. Accepts LF, CRLF, and CR line endings and ignores a leading BOM and trailing newline.
 */
export function parseCsv(source: string, delimiter: string, maxRows: number): CsvTable {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;
	let rowStart = i;

	const endRow = () => {
		row.push(field);
		rows.push(row);
		row = [];
		field = '';
	};

	while (i < source.length) {
		const char = source[i];

		if (quoted) {
			if (char !== '"') {
				field += char;
				i++;
			} else if (source[i + 1] === '"') {
				field += '"';
				i += 2;
			} else {
				quoted = false;
				i++;
			}

			continue;
		}

		if (char === '"' && field === '') {
			quoted = true;
			i++;
		} else if (char === delimiter) {
			row.push(field);
			field = '';
			i++;
		} else if (char === '\n' || char === '\r') {
			i += char === '\r' && source[i + 1] === '\n' ? 2 : 1;
			endRow();
			rowStart = i;

			if (rows.length === maxRows) return { rows, truncated: i < source.length };
		} else {
			field += char;
			i++;
		}
	}

	if (i > rowStart) endRow();

	return { rows, truncated: false };
}
