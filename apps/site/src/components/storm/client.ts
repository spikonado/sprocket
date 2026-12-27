import controllerTop from '@/assets/storm/controller-top.webp';
import devboardTop from '@/assets/storm/devboard-top.webp';
import parts from '@/assets/storm/parts.glb?url';
import app from '@/assets/storm/sprocket-dark.webp';
import watchDial from '@/assets/storm/watch-dial.webp';
import type { StormMessage } from '@/components/storm/protocol';

/** Draws the storm away from the page's thread. It starts loading as soon as this module runs. */
export const stormWorker = new Worker(new URL('./storm-worker.ts', import.meta.url), {
	type: 'module'
});

export const tellStorm = (message: StormMessage, transfer: Transferable[] = []) =>
	stormWorker.postMessage(message, transfer);

const absolute = (url: string) => new URL(url, location.href).href;

tellStorm({
	type: 'load',
	assets: {
		parts: absolute(parts),
		controllerTop: absolute(controllerTop.src),
		devboardTop: absolute(devboardTop.src),
		watchDial: absolute(watchDial.src),
		app: { src: absolute(app.src), width: app.width, height: app.height }
	}
});
