import { useEffect, useRef } from 'react';
import { ArrowLeft, Globe, Lock, type LucideIcon } from 'lucide-react';
import type { RepositoryVisibility } from '$lib/types/sprocket';

export type RepositorySource = 'clone' | 'create';

const visibilities: {
	id: RepositoryVisibility;
	title: string;
	description: string;
	Icon: LucideIcon;
}[] = [
	{ id: 'private', title: 'Private', description: 'Only you and people you invite.', Icon: Lock },
	{ id: 'public', title: 'Public', description: 'Anyone on the internet can see it.', Icon: Globe }
];

export function BackButton({ onClick }: { onClick: () => void }) {
	return (
		<button
			type="button"
			className="text-muted-foreground hover:text-foreground hover:bg-hover-fill flex items-center gap-1.5 self-start rounded-lg px-2 py-1 text-sm transition"
			onClick={onClick}
		>
			<ArrowLeft className="size-4" strokeWidth={2} />
			Back
		</button>
	);
}

export function RepositoryForm({
	source,
	repository,
	visibility,
	signedIn,
	onRepositoryChange,
	onVisibilityChange,
	onBack,
	onNext
}: {
	source: RepositorySource;
	repository: string;
	visibility: RepositoryVisibility;
	signedIn: boolean;
	onRepositoryChange: (repository: string) => void;
	onVisibilityChange: (visibility: RepositoryVisibility) => void;
	onBack: () => void;
	onNext: () => void;
}) {
	const inputRef = useRef<HTMLInputElement | null>(null);
	const canContinue = signedIn && repository.trim().length > 0;

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	return (
		<form
			className="flex flex-col gap-4 pb-2"
			onSubmit={(event) => {
				event.preventDefault();

				if (canContinue) {
					onNext();
				}
			}}
		>
			<BackButton onClick={onBack} />
			<label className="flex flex-col gap-1.5">
				<span className="text-muted-foreground text-sm">
					{source === 'clone' ? 'Repository' : 'Name'}
				</span>
				<input
					ref={inputRef}
					className="border-border text-foreground placeholder:text-muted-foreground focus:border-foreground/40 rounded-xl border bg-transparent px-3 py-2.5 text-base outline-none"
					value={repository}
					onChange={(event) => onRepositoryChange(event.currentTarget.value)}
					placeholder={
						source === 'clone' ? 'owner/repo or https://github.com/owner/repo' : 'my-robot'
					}
					aria-label={source === 'clone' ? 'Repository to clone' : 'Repository name'}
					autoComplete="off"
					spellCheck={false}
				/>
			</label>
			{source === 'create' && (
				<div className="flex flex-col gap-3 sm:flex-row" role="radiogroup" aria-label="Visibility">
					{visibilities.map(({ id, title, description, Icon }) => (
						<button
							key={id}
							type="button"
							role="radio"
							aria-checked={visibility === id}
							className={`border-border hover:bg-hover-fill focus-visible:ring-ring flex min-w-0 flex-1 flex-col items-start gap-3 rounded-2xl border p-4 text-left transition outline-none focus-visible:ring-2 ${
								visibility === id ? 'border-foreground/50 bg-hover-fill' : ''
							}`}
							onClick={() => onVisibilityChange(id)}
						>
							<span className="flex items-center gap-2">
								<Icon className="size-4" strokeWidth={2} />
								<span className="text-foreground text-sm font-medium">{title}</span>
							</span>
							<span className="text-muted-foreground text-sm">{description}</span>
						</button>
					))}
				</div>
			)}
			<div className="flex items-center justify-between gap-3">
				<p className="text-muted-foreground text-sm">
					{signedIn
						? 'Uses your GitHub login from Settings → Integrations.'
						: 'Sign in to use GitHub.'}
				</p>
				<button
					type="submit"
					className="border-border text-foreground bg-hover-fill hover:bg-hover-fill-strong shrink-0 rounded-lg border px-3 py-1.5 text-sm transition disabled:cursor-not-allowed disabled:opacity-40"
					disabled={!canContinue}
				>
					Choose folder
				</button>
			</div>
		</form>
	);
}
