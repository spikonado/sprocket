import { expect, it, vi } from 'vitest';
import { demoProject } from './fixtures/demo-project';
import { prompt, say } from './fixtures/rows';
import { DemoState } from './demo-state';

it('plays the first turn, then the next one when its prompt is sent', async () => {
	const project = demoProject({
		name: 'arm',
		files: {},
		threads: [
			{
				id: 'arm',
				title: 'Arm',
				model: 'model',
				effort: 'medium',
				minutesAgo: 1,
				turns: [
					{ steps: [prompt('Build an arm'), say('Built.')] },
					{ steps: [prompt('Cover the back'), say('Covered.')] }
				]
			}
		]
	});

	const state = new DemoState([project], { threadId: 'arm', start: Promise.resolve() });
	const finished = () => vi.waitFor(() => expect(state.run('arm').status).toBe('idle'));

	state.open('arm');
	await vi.waitFor(() => expect(state.run('arm').status).toBe('running'));
	state.skip('arm');
	await finished();
	expect(state.nextPrompt('arm')).toBe('Cover the back');

	const id = state.record('arm')!._id;
	state.submitPrompt(id, project.project.repositoryKey, 'Cover the back', 'model', 'medium');
	state.skip('arm');
	await finished();
	expect(state.nextPrompt('arm')).toBeUndefined();
});
