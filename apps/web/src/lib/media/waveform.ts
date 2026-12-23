const MAX_WAVEFORM_BYTES = 32 * 1024 * 1024;
const DECODE_SAMPLE_RATE = 8000;

/** Decoding holds the whole file in memory, so longer recordings play without a waveform. */
export const MAX_WAVEFORM_SECONDS = 20 * 60;

/** The loudness of `count` equal slices, scaled so the loudest is 1. */
function loudnessBars(samples: Float32Array, count: number) {
	const bars = Array.from({ length: count }, (_, bar) => {
		const start = Math.floor((bar * samples.length) / count);
		const end = Math.floor(((bar + 1) * samples.length) / count);
		let sum = 0;

		for (let index = start; index < end; index++) sum += samples[index] ** 2;

		return Math.sqrt(sum / Math.max(1, end - start));
	});

	const loudest = Math.max(...bars);

	return loudest > 0 ? bars.map((bar) => bar / loudest) : bars;
}

export async function loadWaveform(url: string, count: number, signal: AbortSignal) {
	const response = await fetch(url, {
		signal,
		headers: { range: `bytes=0-${MAX_WAVEFORM_BYTES - 1}` }
	});

	if (!response.ok || Number(response.headers.get('content-length')) >= MAX_WAVEFORM_BYTES) {
		await response.body?.cancel();

		return null;
	}

	const context = new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE);
	const audio = await context.decodeAudioData(await response.arrayBuffer());

	return loudnessBars(audio.getChannelData(0), count);
}
