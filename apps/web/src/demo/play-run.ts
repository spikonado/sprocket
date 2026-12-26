import type { TranscriptRow } from '$lib/types/sprocket';
import type { TranscriptFixture } from './fixtures/types';
import type { DemoTranscripts } from './transcript-api';

const WORDS_PER_CHUNK = 3;

export type ReplayApproval = { title: string; onApprove: () => void };

/** Resolves after `ms` or when `finish` is called, and rejects when the run is stopped. */
function wait(ms: number, stop: AbortSignal, onStart?: (finish: () => void) => void) {
	return new Promise<void>((resolve, reject) => {
		stop.throwIfAborted();

		const timer = setTimeout(finish, ms);

		function finish() {
			clearTimeout(timer);
			stop.removeEventListener('abort', finish);

			if (stop.aborted) reject(stop.reason);
			else resolve();
		}

		stop.addEventListener('abort', finish);
		onStart?.(finish);
	});
}

function startedItem(row: TranscriptRow): TranscriptRow {
	if (row.kind === 'tool') return { ...row, status: 'running' };

	if (row.kind === 'reasoning') return { ...row, running: true };

	return row;
}

function cancelledItem(row: TranscriptRow): TranscriptRow {
	if (row.kind === 'tool') return { ...row, status: 'cancelled' };

	return row;
}

/** Streams a recorded run into the transcript the way the local server would while the agent works. */
export async function playRun(
	transcripts: DemoTranscripts,
	threadId: string,
	run: TranscriptFixture,
	stop: AbortSignal,
	setApproval: (approval?: ReplayApproval) => void
): Promise<void> {
	try {
		for (const row of run.rows) {
			if (row.kind === 'text') {
				let text = '';
				transcripts.putRow(threadId, { ...row, text, running: true });

				try {
					const words = row.text.match(/\S+\s*/g) ?? [];

					while (words.length > 0) {
						await wait(30, stop);

						const chunk = words.splice(0, WORDS_PER_CHUNK).join('');
						text += chunk;
						transcripts.appendText(threadId, row.id, chunk);
					}
				} catch (error) {
					transcripts.putRow(threadId, { ...row, text, running: false });
					throw error;
				}
			} else if (row.kind === 'work') {
				const toolCounts: Record<string, number> = {};
				transcripts.putRow(threadId, { ...row, toolCounts: {}, running: true });

				for (const item of run.work[row.id] ?? []) {
					const detail = run.items[item.id];
					transcripts.putWorkItem(threadId, row.id, startedItem(item));

					try {
						if (item.kind === 'tool' && item.name === 'card_checkout') {
							await wait(9000, stop, (onApprove) =>
								setApproval({ title: `Demo: Approve ${item.summary}`, onApprove })
							);
							setApproval();
						} else {
							await wait(300 + Math.random() * 200, stop);
						}
					} catch (error) {
						if (detail) transcripts.putDetail(threadId, cancelledItem(detail));
						transcripts.putWorkItem(threadId, row.id, cancelledItem(item));
						transcripts.putRow(threadId, { ...row, toolCounts, running: false });
						throw error;
					}

					if (detail) transcripts.putDetail(threadId, detail);
					transcripts.putWorkItem(threadId, row.id, item);

					if (item.kind === 'tool') {
						toolCounts[item.name] = (toolCounts[item.name] ?? 0) + 1;
						transcripts.putRow(threadId, { ...row, toolCounts: { ...toolCounts }, running: true });
					}
				}
			}

			transcripts.putRow(threadId, row);
			await wait(row.kind === 'prompt' ? 500 : 150, stop);
		}
	} catch (error) {
		if (!stop.aborted) throw error;
	}
}
