import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';

const SKIP_SECONDS = 5;
const RATES = [1, 1.25, 1.5, 2];

let playingElement: HTMLMediaElement | null = null;

export function usePlayback<T extends HTMLMediaElement>(ref: RefObject<T | null>) {
	const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
	const [playing, setPlaying] = useState(false);
	const [time, setTime] = useState(0);
	const [duration, setDuration] = useState(0);
	const [muted, setMuted] = useState(false);
	const [rate, setRate] = useState(1);
	const findingDuration = useRef(false);

	useEffect(() => {
		const element = ref.current;

		// A hidden <Activity> keeps the element in the page, where it would play on unseen.
		return () => element?.pause();
	}, [ref]);

	useEffect(() => {
		if (!playing) return;

		let frame = requestAnimationFrame(function update() {
			if (ref.current) setTime(ref.current.currentTime);
			frame = requestAnimationFrame(update);
		});

		return () => cancelAnimationFrame(frame);
	}, [playing, ref]);

	function toggle() {
		const element = ref.current;

		if (!element) return;

		if (element.paused) void element.play().catch(() => {});
		else element.pause();
	}

	function seek(next: number) {
		const element = ref.current;

		if (!element || !duration) return;
		element.currentTime = Math.min(Math.max(0, next), duration);
		setTime(element.currentTime);
	}

	function toggleMuted() {
		if (ref.current) ref.current.muted = !ref.current.muted;
	}

	function cycleRate() {
		if (ref.current) ref.current.playbackRate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.ctrlKey || event.metaKey || event.altKey) return;

		const onControl = event.target instanceof Element && event.target.closest('button, a');

		if (event.key === 'ArrowLeft') seek(time - SKIP_SECONDS);
		else if (event.key === 'ArrowRight') seek(time + SKIP_SECONDS);
		else if (event.key === 'm') toggleMuted();
		else if (event.key === 'k' || (event.key === ' ' && !onControl)) toggle();
		else return;

		event.preventDefault();
	}

	const mediaProps = {
		onLoadedMetadata: () => {
			const element = ref.current;

			if (!element) return;

			setStatus('ready');

			// Browser recordings omit their duration until something seeks past the end.
			if (element.duration === Infinity) {
				findingDuration.current = true;
				element.currentTime = Number.MAX_SAFE_INTEGER;
			}
		},
		onDurationChange: () => {
			const element = ref.current;

			if (!element || !Number.isFinite(element.duration)) return;

			setDuration(element.duration);

			if (findingDuration.current) {
				findingDuration.current = false;
				element.currentTime = 0;
			}
		},
		onTimeUpdate: () => {
			if (ref.current && !findingDuration.current) setTime(ref.current.currentTime);
		},
		onPlay: () => {
			if (playingElement !== ref.current) playingElement?.pause();
			playingElement = ref.current;
			setPlaying(true);
		},
		onPause: () => setPlaying(false),
		onVolumeChange: () => setMuted(ref.current?.muted ?? false),
		onRateChange: () => setRate(ref.current?.playbackRate ?? 1),
		onError: () => setStatus('error')
	};

	return {
		status,
		playing,
		time,
		duration,
		muted,
		rate,
		toggle,
		seek,
		toggleMuted,
		cycleRate,
		onKeyDown,
		mediaProps
	};
}

export type Playback = ReturnType<typeof usePlayback>;

export function formatTime(seconds: number) {
	const total = Math.floor(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const rest = String(total % 60).padStart(2, '0');

	return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}
