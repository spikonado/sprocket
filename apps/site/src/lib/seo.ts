export const SITE_NAME = 'Sprocket';
export const SITE_URL = 'https://usesprocket.dev';
export const TWITTER_HANDLE = '@spikonado';

export const ORGANIZATION_NAME = 'Spikonado';
export const ORGANIZATION_URL = 'https://spikonado.com';
export const ORGANIZATION_ID = `${ORGANIZATION_URL}/#organization`;

export const ORGANIZATION_DESCRIPTION =
	'Spikonado helps anyone build apps, robots, devices, and the systems that glue them together.';

export const DEFAULT_TITLE = 'Sprocket | Open-source AI agent for hardware and software';

export const DEFAULT_DESCRIPTION =
	'Sprocket is an open-source AI agent that runs on your computer. It designs circuit boards and 3D parts, writes firmware, and builds and tests apps in the same project.';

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
