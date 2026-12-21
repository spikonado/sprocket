import { useState } from 'react';
import Button from '$lib/components/ui/button/button';
import ComposerNotice, { COMPOSER_ACTION_CLASS } from './composer-notice';
import ConfirmDialog from './confirm-dialog';

export default function LocalThreadCopyNotice({
	title,
	error,
	onDelete
}: {
	title: string | null;
	error: string | null;
	onDelete: () => Promise<void>;
}) {
	const [confirming, setConfirming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const shownError = deleteError ?? error;

	async function confirmDelete() {
		setConfirming(false);
		setDeleting(true);
		setDeleteError(null);

		try {
			await onDelete();
		} catch {
			setDeleteError("Couldn't delete this copy. Try again.");
			setDeleting(false);
		}
	}

	return (
		<footer className="mx-auto w-full max-w-[48rem] shrink-0 space-y-2 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
			<ComposerNotice
				tone="localCopy"
				action={
					<Button
						variant="outline"
						className={COMPOSER_ACTION_CLASS}
						disabled={deleting}
						onclick={() => setConfirming(true)}
					>
						Delete
					</Button>
				}
			>
				This thread expired from the cloud. This copy is only on this machine and is read-only.
			</ComposerNotice>
			{shownError && (
				<p role="alert" className="text-destructive px-1 text-[13px]">
					{shownError}
				</p>
			)}
			{confirming && (
				<ConfirmDialog
					title={`Delete ${title ?? 'thread'}?`}
					description="This deletes this machine’s copy of the thread. You can’t undo this."
					confirmLabel="Delete"
					destructive
					onCancel={() => setConfirming(false)}
					onConfirm={() => void confirmDelete()}
				/>
			)}
		</footer>
	);
}
