import { createStorm, loadStorm } from '@/components/storm/scene';
import type { StormCommand, StormEvent, StormMessage } from '@/components/storm/protocol';

const emit = (event: StormEvent) => postMessage(event);

let loading: ReturnType<typeof loadStorm>;
let storm: Promise<(command: StormCommand) => void>;

const fail = (cause: unknown) =>
	emit({ type: 'failed', message: cause instanceof Error ? cause.message : String(cause) });

addEventListener('message', ({ data }: MessageEvent<StormMessage>) => {
	if (data.type === 'load') {
		loading = loadStorm(data.assets);
	} else if (data.type === 'start') {
		storm = createStorm(data.canvas, loading, data, emit);
		storm.catch(fail);
	} else {
		void storm.then(
			(run) => run(data),
			() => {}
		);
	}
});
