// Preloaded into the dev server so verification can show which origins the server called.
// On-demand routes and src/worker.ts run in workerd, outside this process, so their fetches are
// read from workerd's inspector, whose port shows up when the Cloudflare Vite plugin lists targets.
const { subscribe } = require('node:diagnostics_channel');
const { appendFileSync } = require('node:fs');

const log = process.env.SITE_NET_LOG;
const inspectors = new Set();
const watchedTargets = new Set();

function write(method, url) {
	if (log) appendFileSync(log, `${new Date().toISOString()} ${process.pid} ${method} ${url}\n`);
}

function watchWorker(origin, webSocketUrl) {
	if (watchedTargets.has(webSocketUrl)) return;
	watchedTargets.add(webSocketUrl);
	const socket = new WebSocket(webSocketUrl);
	socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Network.enable' }));
	socket.onmessage = ({ data }) => {
		const { method, params } = JSON.parse(data);
		if (method !== 'Network.requestWillBeSent') return;
		const { hostname } = new URL(params.request.url);
		// Asset and Vite module fetches stay on localhost.
		if (hostname !== 'localhost' && hostname !== '127.0.0.1') {
			write(params.request.method, `${params.request.url} (workerd)`);
		}
	};
	// workerd drops inspector sockets when the Vite plugin reloads the worker.
	socket.onclose = () => {
		watchedTargets.delete(webSocketUrl);
		setTimeout(() => watchInspector(origin), 1000);
	};
	socket.onerror = () => {};
}

async function watchInspector(origin) {
	try {
		const targets = await (await fetch(`${origin}/json`)).json();
		for (const { id, webSocketDebuggerUrl } of targets) {
			if (id.startsWith('core:user:') && !id.startsWith('core:user:__')) {
				watchWorker(origin, webSocketDebuggerUrl);
			}
		}
	} catch {}
}

function onRequest(method, origin, path) {
	write(method, origin + path);
	if (path === '/json' && origin.startsWith('http://127.0.0.1:') && !inspectors.has(origin)) {
		inspectors.add(origin);
		setTimeout(() => watchInspector(origin), 1000);
	}
}

subscribe('undici:request:create', ({ request }) =>
	onRequest(request.method, request.origin, request.path)
);
subscribe('http.client.request.start', ({ request }) =>
	onRequest(request.method, `${request.protocol}//${request.host}`, request.path)
);
