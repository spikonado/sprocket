export type CsvLimits = { maxRows: number; maxColumns: number };

export type CsvTable = {
	rows: string[][];
	/** True when the source has more rows than `maxRows`. */
	truncatedRows: boolean;
	/** True when some row has more fields than `maxColumns`; the extra fields are dropped. */
	truncatedColumns: boolean;
};

/**
 * Parses RFC 4180 delimited text: quoted fields may hold delimiters, line breaks, and `""`
 * escapes. Accepts LF, CRLF, and CR line endings and ignores a leading BOM and trailing newline.
 */
export function parseCsv(
	source: string,
	delimiter: string,
	{ maxRows, maxColumns }: CsvLimits
): CsvTable {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	let truncatedColumns = false;
	let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;
	let rowStart = i;

	const endField = () => {
		if (row.length < maxColumns) row.push(field);
		else truncatedColumns = true;
		field = '';
	};

	const endRow = () => {
		endField();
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
			endField();
			i++;
		} else if (char === '\n' || char === '\r') {
			i += char === '\r' && source[i + 1] === '\n' ? 2 : 1;
			endRow();
			rowStart = i;

			if (rows.length === maxRows)
				return { rows, truncatedRows: i < source.length, truncatedColumns };
		} else {
			field += char;
			i++;
		}
	}

	if (i > rowStart) endRow();

	return { rows, truncatedRows: false, truncatedColumns };
}
