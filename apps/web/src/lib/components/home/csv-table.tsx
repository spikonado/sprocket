import { useMemo } from 'react';
import { parseCsv } from '$lib/csv';

/** Rendering every row of a 2 MB file would stall the panel; the editor still has all of it. */
const MAX_PREVIEW_ROWS = 1_000;

export default function CsvTable({ source, delimiter }: { source: string; delimiter: string }) {
	const { rows, truncated } = useMemo(
		() => parseCsv(source, delimiter, MAX_PREVIEW_ROWS),
		[source, delimiter]
	);

	if (rows.length === 0)
		return <p className="text-muted-foreground text-sm">This file is empty.</p>;

	const [header, ...body] = rows;
	const columns = Math.max(...rows.map((row) => row.length));
	const cell = 'border border-[var(--hairline)] px-2 py-1 align-top whitespace-pre-wrap';

	const cells = (row: string[]) => Array.from({ length: columns }, (_, index) => row[index] ?? '');

	return (
		<>
			<table className="text-foreground w-max min-w-full border-collapse text-[13px]">
				<thead className="bg-muted sticky top-0">
					<tr>
						{cells(header).map((value, index) => (
							<th key={index} scope="col" className={`${cell} text-left font-medium`}>
								{value}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{body.map((row, rowIndex) => (
						<tr key={rowIndex}>
							{cells(row).map((value, index) => (
								<td key={index} className={cell}>
									{value}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			{truncated ? (
				<p className="text-muted-foreground mt-2 text-xs">
					Showing the first {MAX_PREVIEW_ROWS.toLocaleString()} rows. Switch to Edit to see the
					rest.
				</p>
			) : null}
		</>
	);
}
