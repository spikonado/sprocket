import { useEffect, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { useAction } from 'convex/react';
import type { FunctionArgs } from 'convex/server';
import { z } from 'zod';
import { api } from '@convex/_generated/api';
import type { CatalogModel } from '@convex/lib/uiModelCatalog';
import Button from '$lib/components/ui/button/button';
import ProviderLogo from '$lib/components/provider-logo';
import { completionProviderLabels } from '$lib/chat/providers';
import { convexClientErrorMessage } from '$lib/convex-error';

type Deployment = FunctionArgs<typeof api.providerCredentials.saveAzure>['deployments'][number];

/** Azure serves these vendors through the APIs Sprocket calls. */
const AZURE_VENDORS = new Set(['openai', 'anthropic']);

const INPUT_CLASS =
	'border-border bg-hover-fill text-foreground placeholder:text-muted-foreground focus:border-ring h-10 w-full rounded-lg border px-3 text-[13px] outline-none disabled:opacity-50';

const caughtError = z.instanceof(Error).catch(new Error());

const title = completionProviderLabels.azure;

type SettingsLoad = 'loading' | 'loaded' | 'failed';

export default function AzureCard({
	configured,
	loading,
	models,
	onConfiguredChange
}: {
	configured: boolean;
	loading: boolean;
	models: readonly CatalogModel[];
	onConfiguredChange: (configured: boolean) => void;
}) {
	const getAzureSettings = useAction(api.providerCredentials.getAzureSettings);
	const saveAzure = useAction(api.providerCredentials.saveAzure);
	const removeApiKey = useAction(api.providerCredentials.removeApiKey);
	const [resource, setResource] = useState('');
	const [apiKey, setApiKey] = useState('');
	const [deployments, setDeployments] = useState<Deployment[]>([]);
	const [pending, setPending] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);
	const [settingsLoad, setSettingsLoad] = useState<SettingsLoad>('loading');
	const [loadAttempt, setLoadAttempt] = useState(0);
	const azureModels = models.filter((model) => AZURE_VENDORS.has(model.provider));

	useEffect(() => {
		if (!configured) return;
		let active = true;
		getAzureSettings({})
			.then((settings) => {
				if (!active) return;

				if (settings) {
					setResource(settings.resource);
					setDeployments(settings.deployments);
				}

				setSettingsLoad('loaded');
			})
			.catch(() => {
				if (active) setSettingsLoad('failed');
			});

		return () => {
			active = false;
		};
	}, [configured, getAzureSettings, loadAttempt]);

	function retryLoad() {
		setSettingsLoad('loading');
		setLoadAttempt((attempt) => attempt + 1);
	}

	function updateDeployment(index: number, change: Partial<Deployment>) {
		setDeployments((rows) => rows.map((row, i) => (i === index ? { ...row, ...change } : row)));
	}

	async function save(event: FormEvent) {
		event.preventDefault();

		if (pending) return;
		setPending(true);
		setError(null);
		setSaved(false);

		try {
			await saveAzure({ resource, apiKey: apiKey.trim() || undefined, deployments });
			setApiKey('');
			setSaved(true);
			onConfiguredChange(true);
		} catch (caught) {
			setError(
				convexClientErrorMessage(caughtError.parse(caught)) ??
					`Couldn’t save the ${title} settings.`
			);
		} finally {
			setPending(false);
		}
	}

	async function remove() {
		if (pending) return;
		setPending(true);
		setError(null);
		setSaved(false);

		try {
			await removeApiKey({ provider: 'azure' });
			setConfirmRemove(false);
			setResource('');
			setDeployments([]);
			onConfiguredChange(false);
		} catch (caught) {
			setError(convexClientErrorMessage(caughtError.parse(caught)) ?? `Couldn’t remove ${title}.`);
		} finally {
			setPending(false);
		}
	}

	// Saving replaces the stored deployments, so edits wait for them to load.
	const disabled = pending || loading || (configured && settingsLoad !== 'loaded');

	return (
		<section className="border-border rounded-xl border p-5" aria-label={title}>
			<div className="flex items-center gap-3">
				<ProviderLogo provider="azure" className="size-5" />
				<div className="min-w-0 flex-1">
					<p className="text-foreground text-[15px]">{title}</p>
					<p className="text-muted-foreground mt-0.5 text-[12px]">
						{loading ? 'Checking configuration…' : configured ? 'Connected' : 'Not configured'}
					</p>
				</div>
			</div>

			<form className="mt-5 space-y-3" onSubmit={(event) => void save(event)}>
				<label className="block space-y-1.5">
					<span className="text-muted-foreground text-[12px]">Resource name or endpoint</span>
					<input
						value={resource}
						onChange={(event) => setResource(event.currentTarget.value)}
						autoComplete="off"
						spellCheck={false}
						placeholder="https://my-resource.openai.azure.com"
						disabled={disabled}
						className={`${INPUT_CLASS} font-mono`}
					/>
				</label>

				<label className="block space-y-1.5">
					<span className="text-muted-foreground text-[12px]">API key</span>
					<input
						type="password"
						value={apiKey}
						onChange={(event) => setApiKey(event.currentTarget.value)}
						autoComplete="off"
						spellCheck={false}
						placeholder={configured ? 'Keep the saved key' : 'Key 1 or Key 2'}
						disabled={disabled}
						className={`${INPUT_CLASS} font-mono`}
					/>
				</label>

				<fieldset className="space-y-1.5">
					<legend className="text-muted-foreground text-[12px]">Deployment names</legend>
					<p className="text-muted-foreground text-[12px] leading-5">
						Sprocket calls each OpenAI and Claude model through the deployment name Foundry
						suggests. Map the ones you named differently.
					</p>
					{deployments.map((row, index) => (
						<div key={index} className="flex items-center gap-2">
							<select
								aria-label="Model"
								value={row.model}
								onChange={(event) => updateDeployment(index, { model: event.currentTarget.value })}
								disabled={disabled}
								className={INPUT_CLASS}
							>
								<option value="">Choose a model</option>
								{azureModels.map((model) => (
									<option key={model.id} value={model.id}>
										{model.label}
									</option>
								))}
								{row.model && !azureModels.some((model) => model.id === row.model) && (
									<option value={row.model}>{row.model}</option>
								)}
							</select>
							<input
								aria-label="Deployment name"
								value={row.deployment}
								onChange={(event) =>
									updateDeployment(index, { deployment: event.currentTarget.value })
								}
								autoComplete="off"
								spellCheck={false}
								placeholder="Deployment name"
								disabled={disabled}
								className={`${INPUT_CLASS} font-mono`}
							/>
							<button
								type="button"
								aria-label="Remove deployment"
								disabled={disabled}
								onClick={() => setDeployments((rows) => rows.filter((_, i) => i !== index))}
								className="text-muted-foreground hover:text-foreground flex size-10 shrink-0 items-center justify-center"
							>
								<X className="size-4" />
							</button>
						</div>
					))}
					<button
						type="button"
						disabled={disabled}
						onClick={() => setDeployments((rows) => [...rows, { model: '', deployment: '' }])}
						className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-[13px] disabled:opacity-50"
					>
						<Plus className="size-4" />
						Map a deployment
					</button>
				</fieldset>

				<div className="flex flex-wrap items-center gap-3">
					<Button
						type="submit"
						disabled={disabled || !resource.trim() || (!configured && !apiKey.trim())}
					>
						{pending ? 'Saving…' : configured ? 'Save changes' : `Connect ${title}`}
					</Button>
					{configured && !confirmRemove ? (
						<Button
							type="button"
							variant="outline"
							disabled={pending}
							onclick={() => setConfirmRemove(true)}
						>
							Remove
						</Button>
					) : confirmRemove ? (
						<>
							<Button
								type="button"
								variant="outline"
								disabled={pending}
								onclick={() => void remove()}
							>
								{pending ? 'Removing…' : 'Confirm removal'}
							</Button>
							<button
								type="button"
								className="text-muted-foreground hover:text-foreground text-[13px]"
								disabled={pending}
								onClick={() => setConfirmRemove(false)}
							>
								Cancel
							</button>
						</>
					) : null}
					{saved && <span className="text-muted-foreground text-[12px]">Saved</span>}
				</div>
			</form>

			{error && (
				<p className="text-destructive mt-4 text-sm" role="alert">
					{error}
				</p>
			)}
			{configured && settingsLoad === 'failed' && (
				<div className="mt-4 flex items-center gap-3">
					<p className="text-destructive text-sm" role="alert">
						Couldn’t load the {title} settings.
					</p>
					<button
						type="button"
						onClick={retryLoad}
						className="text-muted-foreground hover:text-foreground text-[13px]"
					>
						Retry
					</button>
				</div>
			)}
		</section>
	);
}
