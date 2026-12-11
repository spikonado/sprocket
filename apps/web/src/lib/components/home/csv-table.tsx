import { useMemo } from 'react';
import { parseCsv } from '$lib/csv';

// Rendering all of a 2 MB file would stall the panel, so the preview stays within a cell
// budget. Wide files show fewer rows. The editor still has the whole file.
const MAX_PREVIEW_ROWS = 1_000;

const MAX_PREVIEW_COLUMNS = 100;

const MAX_PREVIEW_CELLS = 50_000;

const CELL = 'border border-[var(--hairline)] px-2 py-1 align-top whitespace-pre-wrap';

export default function CsvTable({ source, delimiter }: { source: string; delimiter: string }) {
	const { rows, columns, truncatedRows, truncatedColumns } = useMemo(() => {
		const parsed = parseCsv(source, delimiter, {
			maxRows: MAX_PREVIEW_ROWS,
			maxColumns: MAX_PREVIEW_COLUMNS
		});

		const columns = Math.max(1, ...parsed.rows.map((row) => row.length));
		const shownRows = Math.floor(MAX_PREVIEW_CELLS / columns);

		return {
			rows: parsed.rows.slice(0, shownRows),
			columns,
			truncatedRows: parsed.truncatedRows || parsed.rows.length > shownRows,
			truncatedColumns: parsed.truncatedColumns
		};
	}, [source, delimiter]);

	if (rows.length === 0)
		return <p className="text-muted-foreground text-sm">This file is empty.</p>;

	const [header, ...body] = rows;

	const cells = (row: string[]) => Array.from({ length: columns }, (_, index) => row[index] ?? '');

	return (
		<>
			<table className="text-foreground w-max min-w-full border-collapse text-[13px]">
				<thead className="bg-muted sticky top-0">
					<tr>
						{cells(header).map((value, index) => (
							<th key={index} scope="col" className={`${CELL} text-left font-medium`}>
								{value}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{body.map((row, rowIndex) => (
						<tr key={rowIndex}>
							{cells(row).map((value, index) => (
								<td key={index} className={CELL}>
									{value}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			{truncatedRows || truncatedColumns ? (
				<p className="text-muted-foreground mt-2 text-xs">
					Showing the first {rows.length.toLocaleString()} rows
					{truncatedColumns ? ` and ${MAX_PREVIEW_COLUMNS} columns` : ''}. Switch to Edit to see the
					rest.
				</p>
			) : null}
		</>
	);
}
