import Button from '$lib/components/ui/button/button';
import { DOWNLOAD_URL } from './fixtures/preview-reply';

/** Tells a visitor what the replay is doing and what they can do next. */
export default function DemoGuide({
	playing,
	promptsLeft,
	onSkip,
	onSend
}: {
	playing: boolean;
	promptsLeft: number;
	onSkip: () => void;
	onSend: () => void;
}) {
	const buttonClass = 'h-8 shrink-0 px-3 text-xs';

	return (
		<div className="text-muted-foreground flex min-h-9 items-center justify-between gap-3 px-1 text-[13px]">
			{playing ? (
				<>
					<p>Replaying at high speed</p>
					<Button variant="outline" className={buttonClass} onclick={onSkip}>
						Skip to the answer
					</Button>
				</>
			) : promptsLeft > 0 ? (
				<>
					<p>{promptsLeft === 1 ? 'The last prompt is ready.' : 'The next prompt is ready.'}</p>
					<Button className={buttonClass} onclick={onSend}>
						Send it
					</Button>
				</>
			) : (
				<>
					<p>That's the whole thread. Look around the project.</p>
					<a href={DOWNLOAD_URL} className="text-foreground shrink-0 underline underline-offset-4">
						Download Sprocket
					</a>
				</>
			)}
		</div>
	);
}
