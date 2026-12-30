import CopyCommand from '@/components/copy-command';
import { MAC_DOWNLOAD_DIALOG_ID } from '@/components/sprocket-download';
import { track } from '@/lib/analytics/client';
import { SPROCKET_INSTALL_COMMAND, type SprocketDesktopAsset } from '@/lib/sprocket-releases';
import { marketingButtonPrimaryClass, marketingTextLinkClass } from '@/styles/marketing';

interface Props {
	installers: SprocketDesktopAsset[];
	tagName: string;
}

export default function MacDownloadDialog({ installers, tagName }: Props) {
	const cliOnly = installers.length === 0;

	return (
		<dialog
			id={MAC_DOWNLOAD_DIALOG_ID}
			aria-labelledby="mac-download-title"
			closedby="any"
			className="bg-surface text-foreground backdrop:bg-foreground/40 m-auto w-[calc(100%-2rem)] max-w-xl overscroll-contain rounded-2xl p-6 shadow-xl backdrop:overflow-hidden backdrop:overscroll-contain sm:p-8"
		>
			<h2 id="mac-download-title" className="text-2xl font-semibold tracking-tight">
				{cliOnly ? 'Install the Sprocket CLI on Mac' : 'Download Sprocket for Mac'}
			</h2>
			{cliOnly ? (
				<p className="text-muted-foreground mt-3">
					The signed Mac app isn't available yet. Run this command in Terminal to install the CLI on
					Apple Silicon or Intel.
				</p>
			) : (
				<>
					<p className="text-muted-foreground mt-3">
						Open the Apple menu and choose{' '}
						<strong className="text-foreground font-medium">About This Mac</strong>. Look for an
						Apple chip or an Intel processor.
					</p>
					<ul className="divide-border border-border my-5 divide-y rounded-xl border">
						{installers.map((asset) => (
							<li key={asset.platform}>
								<a
									href={asset.url}
									download={asset.filename}
									className="hover:bg-accent-soft flex items-center justify-between gap-3 px-4 py-4 font-medium"
									onClick={(event) =>
										track(
											'sprocket_download_clicked',
											{
												variant: 'primary',
												platform: asset.platform,
												os: 'mac',
												release_tag: tagName
											},
											event.currentTarget
										)
									}
								>
									{asset.shortLabel}
									<span className={`${marketingTextLinkClass} text-sm`}>Download .dmg</span>
								</a>
							</li>
						))}
					</ul>
					<p className="text-sm">Prefer the CLI? Run this command in Terminal:</p>
				</>
			)}
			<CopyCommand command={SPROCKET_INSTALL_COMMAND} className="mt-4" />
			{cliOnly && (
				<>
					<p className="text-muted-foreground mt-5">Then launch Sprocket:</p>
					<CopyCommand command="sprocket" className="mt-3" />
				</>
			)}
			<form method="dialog" className="mt-6 flex items-center justify-between gap-3 text-sm">
				<a href="/docs/install" className={marketingTextLinkClass}>
					Installation guide
				</a>
				<button className={marketingButtonPrimaryClass}>Close</button>
			</form>
		</dialog>
	);
}
