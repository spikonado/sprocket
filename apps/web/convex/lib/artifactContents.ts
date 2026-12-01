import type { Doc } from '@convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '@convex/_generated/server';
import schema from '@convex/schema';

export const vArtifactMetadata = schema
	.doc('artifacts')
	.omit('content', 'scope', 'type', 'sourcePath');

export function artifactMetadata(artifact: Doc<'artifacts'>) {
	return {
		_id: artifact._id,
		_creationTime: artifact._creationTime,
		userId: artifact.userId,
		repositoryKey: artifact.repositoryKey,
		registrationId: artifact.registrationId,
		title: artifact.title,
		revision: artifact.revision,
		updatedAt: artifact.updatedAt
	};
}

export async function artifactContents(ctx: QueryCtx, artifact: Doc<'artifacts'>) {
	return await ctx.db
		.query('artifactContents')
		.withIndex('by_artifactId', (q) => q.eq('artifactId', artifact._id))
		.unique();
}

export async function artifactContent(ctx: QueryCtx, artifact: Doc<'artifacts'>) {
	const contents = await artifactContents(ctx, artifact);

	if (contents) return contents.content;

	if (artifact.content === undefined) throw new Error('Artifact content is missing.');

	return artifact.content;
}

export async function writeArtifactContent(
	ctx: MutationCtx,
	artifact: Doc<'artifacts'>,
	content: string
) {
	const contents = await artifactContents(ctx, artifact);

	if (contents) await ctx.db.patch('artifactContents', contents._id, { content });
	else await ctx.db.insert('artifactContents', { artifactId: artifact._id, content });
}

export const retiredArtifactFields = {
	content: undefined,
	scope: undefined,
	type: undefined,
	sourcePath: undefined
};
