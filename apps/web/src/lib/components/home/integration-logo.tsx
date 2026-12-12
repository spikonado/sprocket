import { cn } from '$lib/utils';

const LOGO_DIR = '../../../../../../integrations';

// `no-inline` keeps ~50 logos out of the JS bundle as data URLs.
const logoUrls = import.meta.glob<string>('../../../../../../integrations/*/logo*.{svg,png}', {
	eager: true,
	query: '?no-inline',
	import: 'default'
});

function logoUrl(id: string, name: 'logo' | 'logo-dark') {
	return logoUrls[`${LOGO_DIR}/${id}/${name}.svg`] ?? logoUrls[`${LOGO_DIR}/${id}/${name}.png`];
}

/** Renders `integrations/<id>/logo.*`, swapping in `logo-dark.*` on the dark theme when it exists. */
export function IntegrationLogo({ id }: { id: string }) {
	const dark = logoUrl(id, 'logo-dark');

	return (
		<>
			<img
				src={logoUrl(id, 'logo')}
				alt=""
				className={cn('object-contain p-[6%]', dark && 'dark:hidden')}
			/>
			{dark && <img src={dark} alt="" className="hidden object-contain p-[6%] dark:block" />}
		</>
	);
}
