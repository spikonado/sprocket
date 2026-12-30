export const SITE_NAME = 'Sprocket';
export const SITE_URL = 'https://usesprocket.dev';
export const TWITTER_HANDLE = '@spikonado';

export const ORGANIZATION_NAME = 'Spikonado';
export const ORGANIZATION_URL = 'https://spikonado.com';
export const ORGANIZATION_ID = `${ORGANIZATION_URL}/#organization`;

/** spikonado.com uses the same `@id` for Sprocket, so search engines merge both descriptions. */
export const SOFTWARE_ID = `${SITE_URL}/#software`;

export const PRODUCT_HUNT_URL = 'https://www.producthunt.com/products/sprocket-2';

export const TAGLINE = 'The best AI agent for building real products';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;

export const DEFAULT_TITLE = `${SITE_NAME} | ${TAGLINE}`;

export const DEFAULT_DESCRIPTION =
	'Sprocket is the best AI agent for building real products. Design circuit boards and enclosures, write firmware, build apps and games, and animate 3D models.';

export const SOFTWARE_LD = {
	'@type': 'SoftwareApplication',
	'@id': SOFTWARE_ID,
	name: SITE_NAME,
	applicationCategory: 'DeveloperApplication',
	operatingSystem: 'Windows, macOS, Linux',
	url: `${SITE_URL}/`,
	license: 'https://www.gnu.org/licenses/agpl-3.0.html',
	isAccessibleForFree: true,
	publisher: { '@id': ORGANIZATION_ID }
};

/** Markdown copy of a page for AI agents, such as `/index.md` for `/` and `/pricing.md` for `/pricing`. */
export function markdownPath(pathname: string): string {
	const route = pathname.replace(/^\/|\/$/g, '');

	return `/${route || 'index'}.md`;
}

export function markdownDocument(page: {
	title: string;
	description: string;
	url: string;
	body: string;
}): string {
	const frontmatter = [
		'---',
		`title: ${JSON.stringify(page.title)}`,
		`description: ${JSON.stringify(page.description)}`,
		`url: ${page.url}`,
		'---'
	].join('\n');

	return `${frontmatter}\n\n${page.body.trim()}\n`;
}

export type FaqEntry = { question: string; answer: string };

export function faqSchema(entries: readonly FaqEntry[]) {
	return {
		'@type': 'FAQPage',
		mainEntity: entries.map(({ question, answer }) => ({
			'@type': 'Question',
			name: question,
			acceptedAnswer: { '@type': 'Answer', text: answer }
		}))
	};
}

export const ORGANIZATION_SOCIALS = [
	{ label: 'GitHub', href: 'https://github.com/spikonado' },
	{ label: 'X', href: 'https://x.com/spikonado' },
	{ label: 'YouTube', href: 'https://youtube.com/spikonado' },
	{ label: 'Instagram', href: 'https://instagram.com/spikonado' },
	{ label: 'Facebook', href: 'https://facebook.com/spikonado' }
] as const;
