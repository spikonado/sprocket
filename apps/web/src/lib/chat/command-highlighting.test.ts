import { describe, expect, it } from 'vitest';
import { pythonScriptRanges } from './command-highlighting';

function scripts(command: string) {
	return pythonScriptRanges(command).map(({ start, end }) => command.slice(start, end));
}

describe('python script detection', () => {
	it('leaves heredocs of later shell commands to the shell', () => {
		expect(scripts("python3 script.py && cat <<'EOF'\nexport HOME=/tmp\nEOF")).toEqual([]);
	});
});
