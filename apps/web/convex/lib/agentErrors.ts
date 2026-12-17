import { isRunFinalStatus, type vRunStatus } from '@convex/lib/validators';
import agentErrorMessages from '@convex/lib/agentErrorCodes.json';
import { ConvexError } from 'convex/values';
import { z } from 'zod';
import type { Infer } from 'convex/values';

export type AgentErrorCode = keyof typeof agentErrorMessages;

export function agentError(code: AgentErrorCode): ConvexError<{ code: string; message: string }> {
	return new ConvexError({ code, message: agentErrorMessages[code] });
}

export const RUN_NO_LONGER_ACTIVE = agentErrorMessages.RUN_NO_LONGER_ACTIVE;

export const FREE_PLAN_SCRAPE =
	'Failed to scrape the URL locally. Upgrade to a paid Sprocket plan to run hosted scraping, or use the Context.dev integration.';

export const FREE_PLAN_PARSE =
	'Failed to parse the file locally. Upgrade to a paid Sprocket plan to run hosted parsing, or use the Firecrawl integration.';

export const FREE_PLAN_SEARCH =
	'Hosted web search needs a paid Sprocket plan. Upgrade, or use the Exa integration.';

export function retiredCloudRequest(): never {
	throw new ConvexError('Update Sprocket to scrape pages and parse documents in the cloud.');
}

export const RUN_ABANDONED_BY_MACHINE = 'The machine stopped responding before this run finished.';

export function assertRunAcceptsModelCompletion(run: {
	status: Infer<typeof vRunStatus>;
	cancellationRequestedAt?: number;
}): void {
	if (run.cancellationRequestedAt !== undefined || run.status === 'cancelled') {
		throw agentError('RUN_CANCELLED');
	}

	if (isRunFinalStatus(run.status)) {
		throw agentError('RUN_NO_LONGER_ACTIVE');
	}
}

function stripUncaughtPrefix(message: string): string {
	const stripped = message.replace(/^(?:Uncaught (?:Convex)?Error: )+/, '');

	if (stripped === message) return message;
	const newline = stripped.indexOf('\n');

	return newline === -1 ? stripped : stripped.slice(0, newline);
}

/**
 * Converts failures caught in executor-facing tool functions into ConvexErrors
 * so their text reaches the executor client and `job.error`; uncaught Errors
 * are masked to "[Request ID] Server Error" for both audiences in production.
 */
export function toAgentToolConvexError(error: Error): Error {
	if (error instanceof ConvexError) {
		const data = z.string().safeParse(error.data);

		if (!data.success) return error;
		const message = stripUncaughtPrefix(data.data);

		return message === data.data ? error : new ConvexError(message);
	}

	const message = stripUncaughtPrefix(error.message) || error.name;

	return new ConvexError(message);
}
