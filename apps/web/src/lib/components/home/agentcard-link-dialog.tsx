import Button from '$lib/components/ui/button/button';
import ModalDialog from '$lib/components/ui/modal-dialog';
import QrCode from '$lib/components/qr-code';

/** Agentcard saves cards behind a passkey, which many PCs can't create, so the phone is offered first. */
export default function AgentcardLinkDialog({
	title,
	action,
	url,
	onClose
}: {
	title: string;
	action: string;
	url: string;
	onClose: () => void;
}) {
	return (
		<ModalDialog
			title={title}
			description={`Scan with your phone's camera to ${action} with Face ID or your fingerprint.`}
			className="w-[min(24rem,calc(100%-2rem))]"
			onCancel={onClose}
		>
			<QrCode value={url} label="QR code for the Agentcard link" className="mx-auto mt-5 size-52" />
			<p className="text-muted-foreground mt-5 text-xs leading-5">
				You can use this computer instead if it has a passkey, like Touch ID, Windows Hello, or a
				password manager.
			</p>
			<div className="mt-3 flex justify-end gap-2">
				<Button variant="outline" className="h-9 px-4 text-xs" href={url} newTab>
					Open on this computer
				</Button>
				<Button className="h-9 px-4 text-xs" onclick={onClose}>
					Done
				</Button>
			</div>
		</ModalDialog>
	);
}
