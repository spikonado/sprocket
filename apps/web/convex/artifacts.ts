import type { Doc, Id } from '@convex/_generated/dataModel';
import { mutation, query, type MutationCtx, type QueryCtx } from '@convex/_generated/server';
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import { getOwnedThreadRecord } from '@convex/lib/access';
import { posthog } from '@convex/lib/analytics';
import { getExecutionRun, getUserId } from '@convex/lib/auth';
import {
	artifactContent,
	artifactContents,
	artifactMetadata,
	retiredArtifactFields,
	vArtifactMetadata,
	writeArtifactContent
} from '@convex/lib/artifactContents';
import { MAX_FILE_NAME_LENGTH, vLegacyArtifactType } from '@convex/lib/validators';
import { registryState, bumpRegistry } from '@convex/lib/artifactRegistry';
import { ownsActiveRunClaim } from '@convex/lib/runLease';
import { agentError, toAgentToolConvexError } from '@convex/lib/agentErrors';
import { checkWiring, vWiringIssue } from '@convex/lib/wiring';

export const MAX_ARTIFACT_CONTENT_BYTES = 500_000;

const MAX_PAGE_BYTES_READ = 1_000_000;
const MAX_METADATA_BATCH_SIZE = 8;

const vArtifactMutationResult = v.object({ artifactId: v.id('artifacts') });

// Released clients require `type` on stored artifacts and send `contentType`.
const vProjectArtifact = vArtifactMetadata.extend({
	content: v.string(),
	scope: v.literal('project'),
	type: vLegacyArtifactType
});

async function withContent(ctx: QueryCtx, artifact: Doc<'artifacts'>) {
	const extension = /\.([^.]+)$/.exec(artifact.title)?.[1]?.toLowerCase();

	const type =
		extension === 'html' || extension === 'htm'
			? ('html' as const)
			: extension === 'jsx'
				? ('react' as const)
				: ('markdown' as const);

	return {
		...artifactMetadata(artifact),
		content: await artifactContent(ctx, artifact),
		scope: 'project' as const,
		type
	};
}

function validateRepositoryKey(repositoryKey: string): string {
	const trimmed = repositoryKey.trim();

	if (!trimmed) {
		throw new Error('Repository key is required.');
	}

	return trimmed;
}

function validateArtifactTitle(title: string): string {
	const trimmed = title.trim();

	if (!trimmed) {
		throw new Error('Artifact title cannot be empty.');
	}

	if (trimmed.length > MAX_FILE_NAME_LENGTH) {
		throw new Error(`Artifact title cannot exceed ${MAX_FILE_NAME_LENGTH} characters.`);
	}

	return trimmed;
}

function validateArtifactContent(content: string) {
	if (new TextEncoder().encode(content).byteLength > MAX_ARTIFACT_CONTENT_BYTES) {
		throw new Error(`Artifact content cannot exceed ${MAX_ARTIFACT_CONTENT_BYTES} bytes.`);
	}
}

async function requireActiveRun(
	ctx: QueryCtx | MutationCtx,
	runId: Id<'runs'>,
	claimId: string,
	executionSecret: string
): Promise<Doc<'runs'>> {
	const run = await getExecutionRun(ctx, runId, executionSecret);

	if (!ownsActiveRunClaim(run, claimId, Date.now())) {
		throw agentError('RUN_NO_LONGER_ACTIVE');
	}

	return run;
}

async function repositoryKeyForRun(ctx: QueryCtx | MutationCtx, run: Doc<'runs'>): Promise<string> {
	const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);

	return validateRepositoryKey(thread.repositoryKey ?? '');
}

async function listVisibleArtifacts(
	ctx: QueryCtx | MutationCtx,
	userId: string,
	repositoryKey: string,
	cursor: string | null
) {
	const result = await ctx.db
		.query('artifacts')
		.withIndex('by_userId_and_repositoryKey_and_scope', (q) =>
			q.eq('userId', userId).eq('repositoryKey', repositoryKey)
		)
		.paginate({ cursor, numItems: 8, maximumRowsRead: 8, maximumBytesRead: MAX_PAGE_BYTES_READ });

	return {
		page: result.page,
		isDone: result.isDone,
		continueCursor: result.continueCursor,
		revision: (await registryState(ctx, userId, repositoryKey))?.revision ?? 0
	};
}

const pageFields = { isDone: v.boolean(), continueCursor: v.string(), revision: v.number() };

async function findAccessibleArtifact(
	ctx: QueryCtx | MutationCtx,
	artifactId: Id<'artifacts'>,
	userId: string,
	repositoryKey?: string
): Promise<Doc<'artifacts'> | null> {
	const artifact = await ctx.db.get('artifacts', artifactId);

	if (
		artifact &&
		(artifact.userId !== userId ||
			(repositoryKey !== undefined && artifact.repositoryKey !== repositoryKey))
	) {
		throw new Error('Artifact not found.');
	}

	return artifact;
}

async function requireAccessibleArtifact(
	ctx: QueryCtx | MutationCtx,
	artifactId: Id<'artifacts'>,
	userId: string,
	repositoryKey?: string
): Promise<Doc<'artifacts'>> {
	const artifact = await findAccessibleArtifact(ctx, artifactId, userId, repositoryKey);

	if (!artifact) throw new Error('Artifact not found.');

	return artifact;
}

async function deleteAccessibleArtifact(
	ctx: MutationCtx,
	artifactId: Id<'artifacts'>,
	userId: string,
	repositoryKey?: string
) {
	const artifact = await findAccessibleArtifact(ctx, artifactId, userId, repositoryKey);

	if (artifact) {
		const contents = await artifactContents(ctx, artifact);

		if (contents) await ctx.db.delete('artifactContents', contents._id);
		await ctx.db.delete('artifacts', artifactId);
		await bumpRegistry(ctx, userId, artifact.repositoryKey);
	}

	return { artifactId };
}

async function transferAccessibleArtifact(
	ctx: MutationCtx,
	artifactId: Id<'artifacts'>,
	userId: string,
	destination: string
) {
	const repositoryKey = validateRepositoryKey(destination);
	const artifact = await requireAccessibleArtifact(ctx, artifactId, userId);

	if (artifact.repositoryKey !== repositoryKey) {
		await ctx.db.patch('artifacts', artifactId, {
			...retiredArtifactFields,
			repositoryKey,
			updatedAt: Date.now()
		});
		await bumpRegistry(ctx, userId, artifact.repositoryKey);
		await bumpRegistry(ctx, userId, repositoryKey);
	}

	return {};
}

async function writeArtifactFields(
	ctx: MutationCtx,
	artifact: Doc<'artifacts'>,
	fields: {
		content: string;
		title: string;
	}
): Promise<void> {
	if ((await artifactContent(ctx, artifact)) === fields.content && artifact.title === fields.title)
		return;

	await writeArtifactContent(ctx, artifact, fields.content);
	await ctx.db.patch('artifacts', artifact._id, {
		...retiredArtifactFields,
		title: fields.title,
		revision: artifact.revision + 1,
		updatedAt: Date.now()
	});
	await bumpRegistry(ctx, artifact.userId, artifact.repositoryKey);
}

export const addArtifact = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		registrationId: v.string(),
		content: v.string(),
		title: v.string(),
		sourcePath: v.optional(v.string()),
		contentType: v.optional(vLegacyArtifactType)
	},
	returns: vArtifactMutationResult,
	handler: async (ctx, args) => {
		try {
			const run = await requireActiveRun(ctx, args.runId, args.claimId, args.executionSecret);
			const repositoryKey = await repositoryKeyForRun(ctx, run);

			if (!args.registrationId || args.registrationId.length > 128)
				throw new Error('Invalid registration ID.');
			const title = validateArtifactTitle(args.title);
			validateArtifactContent(args.content);

			const existing = await ctx.db
				.query('artifacts')
				.withIndex('by_userId_and_registrationId', (q) =>
					q.eq('userId', run.userId).eq('registrationId', args.registrationId)
				)
				.unique();

			if (existing) {
				return { artifactId: existing._id };
			}

			const record: Omit<Doc<'artifacts'>, '_id' | '_creationTime'> = {
				userId: run.userId,
				repositoryKey,
				registrationId: args.registrationId,
				title,
				revision: 1,
				updatedAt: Date.now()
			};

			const artifactId = await ctx.db.insert('artifacts', record);
			await ctx.db.insert('artifactContents', { artifactId, content: args.content });
			await bumpRegistry(ctx, run.userId, repositoryKey);

			const extension = /\.([^.]+)$/.exec(title)?.[1]?.toLowerCase() ?? 'other';
			await posthog.capture(ctx, {
				distinctId: run.userId,
				event: 'artifact_created',
				properties: {
					artifact_id: artifactId,
					thread_id: run.threadId,
					format: extension
				}
			});

			return { artifactId };
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const editArtifact = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		artifactId: v.id('artifacts'),
		expectedRevision: v.number(),
		content: v.string(),
		title: v.string(),
		sourcePath: v.optional(v.union(v.string(), v.null())),
		contentType: v.optional(vLegacyArtifactType)
	},
	returns: vArtifactMutationResult,
	handler: async (ctx, args) => {
		try {
			const run = await requireActiveRun(ctx, args.runId, args.claimId, args.executionSecret);
			const title = validateArtifactTitle(args.title);
			validateArtifactContent(args.content);

			const artifact = await requireAccessibleArtifact(ctx, args.artifactId, run.userId);

			if (artifact.revision !== args.expectedRevision)
				throw new Error('Artifact changed; reload it before editing.');

			await writeArtifactFields(ctx, artifact, {
				content: args.content,
				title
			});

			return { artifactId: artifact._id };
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const deleteArtifact = mutation({
	args: { artifactId: v.id('artifacts'), repositoryKey: v.string() },
	returns: vArtifactMutationResult,
	handler: async (ctx, args) => {
		const repositoryKey = validateRepositoryKey(args.repositoryKey);
		const userId = await getUserId(ctx);

		return await deleteAccessibleArtifact(ctx, args.artifactId, userId, repositoryKey);
	}
});

export const deleteArtifactForRun = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		artifactId: v.id('artifacts')
	},
	returns: vArtifactMutationResult,
	handler: async (ctx, args) => {
		try {
			const run = await requireActiveRun(ctx, args.runId, args.claimId, args.executionSecret);

			return await deleteAccessibleArtifact(ctx, args.artifactId, run.userId);
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const transferArtifactForRun = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		artifactId: v.id('artifacts'),
		repositoryKey: v.string()
	},
	returns: v.object({}),
	handler: async (ctx, args) => {
		try {
			const run = await requireActiveRun(ctx, args.runId, args.claimId, args.executionSecret);

			return await transferAccessibleArtifact(ctx, args.artifactId, run.userId, args.repositoryKey);
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const transferArtifact = mutation({
	args: { artifactId: v.id('artifacts'), repositoryKey: v.string() },
	returns: v.object({}),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);

		return await transferAccessibleArtifact(ctx, args.artifactId, userId, args.repositoryKey);
	}
});

export const listArtifactsForRun = query({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		repositoryKey: v.optional(v.string()),
		cursor: v.optional(v.union(v.string(), v.null()))
	},
	returns: v.object({
		...pageFields,
		page: v.array(v.object({ artifactId: v.id('artifacts'), title: v.string() }))
	}),
	handler: async (ctx, args) => {
		try {
			const run = await requireActiveRun(ctx, args.runId, args.claimId, args.executionSecret);

			const repositoryKey =
				args.repositoryKey === undefined
					? await repositoryKeyForRun(ctx, run)
					: validateRepositoryKey(args.repositoryKey);

			const result = await listVisibleArtifacts(
				ctx,
				run.userId,
				repositoryKey,
				args.cursor ?? null
			);

			return {
				...result,
				page: result.page.map(({ _id, title }) => ({ artifactId: _id, title }))
			};
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const listArtifacts = query({
	args: {
		repositoryKey: v.string(),
		cursor: v.optional(v.union(v.string(), v.null()))
	},
	returns: v.object({
		...pageFields,
		page: v.array(vProjectArtifact)
	}),
	handler: async (ctx, args) => {
		const repositoryKey = validateRepositoryKey(args.repositoryKey);
		const userId = await getUserId(ctx);
		const result = await listVisibleArtifacts(ctx, userId, repositoryKey, args.cursor ?? null);

		return {
			...result,
			page: await Promise.all(result.page.map((artifact) => withContent(ctx, artifact)))
		};
	}
});

export const listArtifactMetadata = query({
	args: { repositoryKey: v.string(), paginationOpts: paginationOptsValidator },
	returns: paginationResultValidator(vArtifactMetadata.pick('_id', 'title')),
	handler: async (ctx, args) => {
		const repositoryKey = validateRepositoryKey(args.repositoryKey);
		const userId = await getUserId(ctx);

		const result = await ctx.db
			.query('artifacts')
			.withIndex('by_userId_and_repositoryKey_and_scope', (q) =>
				q.eq('userId', userId).eq('repositoryKey', repositoryKey)
			)
			.paginate({
				...args.paginationOpts,
				maximumBytesRead: Math.min(
					args.paginationOpts.maximumBytesRead ?? MAX_PAGE_BYTES_READ,
					MAX_PAGE_BYTES_READ
				)
			});

		return { ...result, page: result.page.map(({ _id, title }) => ({ _id, title })) };
	}
});

export const getArtifactMetadataByIds = query({
	args: { artifactIds: v.array(v.id('artifacts')) },
	returns: v.array(vArtifactMetadata),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const artifactIds = [...new Set(args.artifactIds)];

		if (artifactIds.length > MAX_METADATA_BATCH_SIZE) {
			throw new Error(`Cannot request more than ${MAX_METADATA_BATCH_SIZE} artifacts at once.`);
		}

		const artifacts = await Promise.all(artifactIds.map((id) => ctx.db.get('artifacts', id)));

		return artifacts
			.filter(
				(artifact): artifact is Doc<'artifacts'> => artifact !== null && artifact.userId === userId
			)
			.map(artifactMetadata);
	}
});

export const checkWiringForRun = query({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		content: v.string()
	},
	returns: v.array(vWiringIssue),
	handler: async (ctx, args) => {
		try {
			await requireActiveRun(ctx, args.runId, args.claimId, args.executionSecret);
			validateArtifactContent(args.content);

			return checkWiring(args.content);
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const getArtifactState = query({
	args: { repositoryKey: v.string() },
	returns: v.number(),
	handler: async (ctx, args) => {
		const repositoryKey = validateRepositoryKey(args.repositoryKey);
		const userId = await getUserId(ctx);

		return (await registryState(ctx, userId, repositoryKey))?.revision ?? 0;
	}
});

export const getArtifactForRun = query({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		artifactId: v.id('artifacts')
	},
	returns: vProjectArtifact,
	handler: async (ctx, args) => {
		try {
			const run = await requireActiveRun(ctx, args.runId, args.claimId, args.executionSecret);

			return await withContent(ctx, await requireAccessibleArtifact(ctx, args.artifactId, run.userId));
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const getArtifact = query({
	args: {
		artifactId: v.id('artifacts'),
		repositoryKey: v.string()
	},
	returns: vProjectArtifact,
	handler: async (ctx, args) => {
		const repositoryKey = validateRepositoryKey(args.repositoryKey);
		const userId = await getUserId(ctx);

		return await withContent(
			ctx,
			await requireAccessibleArtifact(ctx, args.artifactId, userId, repositoryKey)
		);
	}
});

export const getArtifactContent = query({
	args: { artifactId: v.id('artifacts'), repositoryKey: v.string() },
	returns: v.union(vArtifactMetadata.extend({ content: v.string() }), v.null()),
	handler: async (ctx, args) => {
		const repositoryKey = validateRepositoryKey(args.repositoryKey);
		const userId = await getUserId(ctx);
		const artifact = await findAccessibleArtifact(ctx, args.artifactId, userId, repositoryKey);

		return artifact
			? { ...artifactMetadata(artifact), content: await artifactContent(ctx, artifact) }
			: null;
	}
});

export const syncArtifact = mutation({
	args: {
		artifactId: v.id('artifacts'),
		repositoryKey: v.string(),
		expectedRevision: v.number(),
		content: v.string()
	},
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const repositoryKey = validateRepositoryKey(args.repositoryKey);
		const userId = await getUserId(ctx);
		validateArtifactContent(args.content);

		const artifact = await findAccessibleArtifact(ctx, args.artifactId, userId, repositoryKey);

		if (!artifact || artifact.revision !== args.expectedRevision) {
			return false;
		}

		await writeArtifactFields(ctx, artifact, { content: args.content, title: artifact.title });

		return true;
	}
});
