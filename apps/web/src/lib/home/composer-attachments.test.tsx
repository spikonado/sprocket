import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FILE_TOO_LARGE_MESSAGE, MAX_FILE_BYTES } from '@convex/lib/fileLimits';
import {
	useComposerAttachments,
	type ComposerAttachmentApi,
	type ComposerAttachmentContext
} from '$lib/home/composer-attachments';

function renderAttachments(context: ComposerAttachmentContext, onError = vi.fn()) {
	return renderHook(
		(context: ComposerAttachmentContext) =>
			useComposerAttachments({
				context,
				onError,
				localServerRequiredMessage: 'Connect to a running Sprocket server to use this project.'
			}),
		{ initialProps: context }
	);
}

function textFile(name = 'notes.txt') {
	return new File(['contents'], name, { type: 'text/plain' });
}

it('rejects files over the upload limit without sending them to the server', async () => {
	const api: ComposerAttachmentApi = {
		uploadTranscriptAttachment: vi.fn(),
		discardTranscriptAttachment: vi.fn()
	};

	const file = textFile();
	Object.defineProperty(file, 'size', { value: MAX_FILE_BYTES + 1 });
	const { result } = renderAttachments({ api, userId: 'user-a', threadId: null });

	await act(async () => {
		result.current.add([file]);
	});

	expect(api.uploadTranscriptAttachment).not.toHaveBeenCalled();
	expect(result.current.items[0]).toMatchObject({
		status: 'error',
		error: FILE_TOO_LARGE_MESSAGE
	});
});
