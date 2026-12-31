import { describe, expect, it } from 'vitest';
import {
	buildDesktopProjectAttachmentsByPath,
	findCanonicalProjectAttachment,
	resolveSubmissionId,
	upsertDesktopProjectAttachment
} from '$lib/home/desktop';
import type { ProjectAttachment } from '$lib/types/sprocket';
import { fixtureId } from '$lib/convex-test-client';

const fileId = fixtureId<'files'>;

const runId = fixtureId<'runs'>;

const recoveredSubmission = {
	prompt: 'Inspect the robot',
	fileIds: [fileId('file-1')],
	reasoningEffort: 'medium' as const,
	serviceTier: 'standard',
	selectedModel: 'gpt-5.6-sol' as const,
	submissionId: 'recovered-id',
	continuationOfRunId: runId('parent-run')
};

function projectAttachment(
	workspacePath: string,
	repositoryKey: string,
	lastUsedAt: number,
	availability: ProjectAttachment['availability'] = 'available',
	attachmentKey: string = `remote:${repositoryKey}`
): ProjectAttachment {
	return {
		workspacePath,
		repositoryKey,
		attachmentKey,
		displayName: repositoryKey,
		availability,
		lastValidatedAt: lastUsedAt,
		lastUsedAt
	};
}

function resolveRecoveredSubmission(
	overrides: Partial<Parameters<typeof resolveSubmissionId>[0]> = {}
) {
	return resolveSubmissionId({
		latestRun: null,
		newSubmissionId: 'new-id',
		prompt: recoveredSubmission.prompt,
		fileIds: recoveredSubmission.fileIds,
		reasoningEffort: recoveredSubmission.reasoningEffort,
		serviceTier: recoveredSubmission.serviceTier,
		continuationOfRunId: recoveredSubmission.continuationOfRunId,
		recoveredSubmission,
		selectedModel: recoveredSubmission.selectedModel,
		...overrides
	});
}

describe('resolveSubmissionId', () => {
	it('reuses only for the expected parent or the same unfinished run', () => {
		expect(
			resolveRecoveredSubmission({
				latestRun: { status: 'failed', submissionId: 'recovered-id' }
			})
		).toBe('new-id');
		expect(
			resolveRecoveredSubmission({
				latestRun: {
					runId: recoveredSubmission.continuationOfRunId,
					status: 'completed',
					submissionId: 'parent-id'
				}
			})
		).toBe('recovered-id');
		expect(
			resolveRecoveredSubmission({
				latestRun: { status: 'queued', submissionId: 'recovered-id' }
			})
		).toBe('recovered-id');
		expect(
			resolveRecoveredSubmission({
				latestRun: { status: 'queued', submissionId: 'newer-id' }
			})
		).toBe('new-id');
	});
});

describe('local project attachments', () => {
	it('indexes one preferred directory per repository', () => {
		const indexed = buildDesktopProjectAttachmentsByPath([
			projectAttachment('/worktrees/main', 'github.com/acme/robot', 1),
			projectAttachment('/worktrees/feature', 'github.com/acme/robot', 2),
			projectAttachment('/worktrees/removed', 'github.com/acme/other', 1, 'unavailable'),
			projectAttachment('/worktrees/other', 'github.com/acme/other', 2)
		]);

		expect(Object.keys(indexed)).toEqual(['/worktrees/main', '/worktrees/other']);
	});

	it('selects the same directory when duplicate input order changes', () => {
		const older = projectAttachment('/worktrees/older', 'github.com/acme/robot', 1);
		const lexicalTie = projectAttachment('/worktrees/a-first', 'github.com/acme/robot', 1);
		const newer = projectAttachment('/worktrees/newer', 'github.com/acme/robot', 1);

		for (const attachments of [
			[older, lexicalTie, newer],
			[newer, older, lexicalTie]
		]) {
			expect(Object.keys(buildDesktopProjectAttachmentsByPath(attachments))).toEqual([
				'/worktrees/a-first'
			]);
		}
	});

	it('keeps unrelated local directories with the same display repository key', () => {
		const indexed = buildDesktopProjectAttachmentsByPath([
			projectAttachment('/clients/acme', 'acme', 1, 'available', 'directory:/clients/acme'),
			projectAttachment('/archive/acme', 'acme', 2, 'available', 'directory:/archive/acme')
		]);

		expect(Object.keys(indexed)).toEqual(['/clients/acme', '/archive/acme']);
	});

	it('finds the surviving attachment after a changed repository is deduplicated', () => {
		const canonical = projectAttachment('/worktrees/existing', 'github.com/acme/replacement', 1);
		const attachments = { '/worktrees/existing': canonical };

		expect(
			findCanonicalProjectAttachment(attachments, {
				workspacePath: '/worktrees/changed',
				repositoryKey: 'github.com/acme/replacement',
				attachmentKey: canonical.attachmentKey
			})
		).toBe(canonical);
		expect(
			findCanonicalProjectAttachment(attachments, {
				workspacePath: '/worktrees/changed',
				repositoryKey: 'github.com/acme/original',
				attachmentKey: 'remote:github.com/acme/original'
			})
		).toBeUndefined();
	});

	it('replaces the displayed directory when the same repository is attached again', () => {
		const current = {
			'/worktrees/main': projectAttachment('/worktrees/main', 'github.com/acme/robot', 2),
			'/projects/other': projectAttachment('/projects/other', 'github.com/acme/other', 1)
		};

		const feature = projectAttachment('/worktrees/feature', 'github.com/acme/robot', 3);

		expect(upsertDesktopProjectAttachment(current, feature)).toEqual({
			'/projects/other': current['/projects/other'],
			'/worktrees/feature': feature
		});
	});
});
