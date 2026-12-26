import type { SupportedReasoningEffort } from '@convex/lib/models';
import type { TranscriptRow } from '$lib/types/sprocket';
import type { Step } from './rows';

/** One thread's transcript as the local server serves it: thread rows, each work row's items, and full item details. */
export type TranscriptFixture = {
	rows: TranscriptRow[];
	work: Record<string, TranscriptRow[]>;
	items: Record<string, TranscriptRow>;
};

/** One run, from the user's prompt to the agent's reply. */
export type DemoTurn = {
	steps: Step[];
};

/** What a thread made, shown beside it. */
export type DemoResult = { file: string } | { artifact: string };

export type DemoThread = {
	id: string;
	title: string;
	model: string;
	effort: SupportedReasoningEffort;
	minutesAgo: number;
	parentId?: string;
	result?: DemoResult;
	turns: DemoTurn[];
};
