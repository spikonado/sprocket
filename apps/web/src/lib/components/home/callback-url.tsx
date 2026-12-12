import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useCopyFeedback } from '$lib/components/use-copy-feedback';
import { secondaryButtonClass } from './connector-parts';

export function CallbackUrl({ url }: { url: string }) {
	const { copied, markCopied, resetCopied } = useCopyFeedback();
	const [error, setError] = useState<string | null>(null);

	async function copy() {
		resetCopied();
		setError(null);

		try {
			await navigator.clipboard.writeText(url);
			markCopied(true);
		} catch {
			setError('Couldn’t copy. Select the URL with the pointer or Tab, then copy it manually.');
		}
	}

	return (
		<div className="space-y-1.5 text-[12px]">
			<div className="flex items-center justify-between gap-3">
				<p>Callback URL</p>
				<button type="button" className={secondaryButtonClass} onClick={() => void copy()}>
					{copied ? (
						<Check className="size-3.5" aria-hidden="true" />
					) : (
						<Copy className="size-3.5" aria-hidden="true" />
					)}
					{copied ? 'Copied callback URL' : 'Copy callback URL'}
				</button>
			</div>
			<code
				className="bg-hover-fill focus-visible:ring-ring block rounded-lg p-3 break-all select-text focus-visible:ring-2"
				tabIndex={0}
				onFocus={(event) => {
					const selection = window.getSelection();
					const range = document.createRange();
					range.selectNodeContents(event.currentTarget);
					selection?.removeAllRanges();
					selection?.addRange(range);
				}}
			>
				{url}
			</code>
			{error && (
				<p className="text-muted-foreground" role="status">
					{error}
				</p>
			)}
		</div>
	);
}
