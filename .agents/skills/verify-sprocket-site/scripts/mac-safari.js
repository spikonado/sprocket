// Safari on a Mac sends no Client Hints, so the site can't tell Apple Silicon from Intel.
for (const [name, value] of Object.entries({
	userAgent:
		'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
	platform: 'MacIntel',
	maxTouchPoints: 0,
	userAgentData: undefined
})) {
	Object.defineProperty(Navigator.prototype, name, { get: () => value, configurable: true });
}
