import type { Infer } from 'convex/values';
import type { vCurrentExecutorJobKind } from '@convex/lib/validators';

type Activity = { verb: string; noun: string; plural?: string };

type SummarizedToolName = Exclude<
	Infer<typeof vCurrentExecutorJobKind>,
	| `poll_${string}`
	| `mandate_${string}`
	| 'add_artifact'
	| 'request_connector'
	| 'search_connectors'
	| 'service_search'
>;

const ACTIVITIES: Record<SummarizedToolName | 'check_docs', Activity> = {
	read_skill: { verb: 'read', noun: 'skill' },
	exec_cmd: { verb: 'ran', noun: 'command' },
	apply_patch: { verb: 'applied', noun: 'patch', plural: 'patches' },
	control_cmd: { verb: 'controlled', noun: 'command' },
	web_search: { verb: 'searched', noun: 'time' },
	lookup_parts: { verb: 'checked', noun: 'part list' },
	scrape_url: { verb: 'fetched', noun: 'page' },
	parse_file: { verb: 'parsed', noun: 'file' },
	screenshot_url: { verb: 'captured', noun: 'screenshot' },
	set_cwd: { verb: 'changed', noun: 'directory', plural: 'directories' },
	link_prs: { verb: 'linked', noun: 'PR group' },
	spawn_subagent: { verb: 'started', noun: 'subagent' },
	control_subagent: { verb: 'controlled', noun: 'subagent' },
	list_subagents: { verb: 'listed', noun: 'subagent group' },
	list_threads: { verb: 'listed', noun: 'thread group' },
	download_threads: { verb: 'downloaded', noun: 'thread' },
	list_subagent_models: { verb: 'listed', noun: 'model group' },
	ask_question: { verb: 'asked', noun: 'question' },
	request_integration: { verb: 'requested', noun: 'integration' },
	search_integrations: { verb: 'searched integrations', noun: 'time' },
	service_describe: { verb: 'discover', noun: 'integration tools' },
	service_tool_describe: { verb: 'read', noun: 'tool schema' },
	service_call: { verb: 'called', noun: 'integration tool' },
	bind_artifact: { verb: 'bound', noun: 'artifact' },
	edit_artifact: { verb: 'updated', noun: 'artifact' },
	save_artifact: { verb: 'saved', noun: 'artifact' },
	delete_artifact: { verb: 'deleted', noun: 'artifact' },
	list_artifacts: { verb: 'listed', noun: 'artifact group' },
	card_checkout: { verb: 'attempted', noun: 'checkout' },
	report_order: { verb: 'recorded', noun: 'order' },
	get_workspace_instructions: { verb: 'read', noun: 'instruction set' },
	check_docs: { verb: 'checked', noun: 'document' }
};

const LEGACY_TOOL_NAMES = new Map<string, keyof typeof ACTIVITIES>([
	['service_search', 'search_integrations'],
	['search_connectors', 'search_integrations'],
	['request_connector', 'request_integration'],
	['exec_command', 'exec_cmd'],
	['control_command', 'control_cmd'],
	['write_stdin', 'control_cmd'],
	['create_artifact', 'bind_artifact'],
	['add_artifact', 'bind_artifact'],
	['update_artifact', 'edit_artifact']
]);

function isPoll(name: string): boolean {
	return name.startsWith('poll_') || name === 'await_question';
}

export function workSummary(counts: Record<string, number>): string | undefined {
	const remaining = new Map<string, number>();
	let hasPolls = false;

	for (const [name, count] of Object.entries(counts)) {
		if (count <= 0) continue;

		if (isPoll(name)) {
			hasPolls = true;
			continue;
		}

		const currentName = LEGACY_TOOL_NAMES.get(name) ?? name;
		remaining.set(currentName, (remaining.get(currentName) ?? 0) + count);
	}

	const phrases: string[] = [];

	for (const [name, activity] of Object.entries(ACTIVITIES)) {
		const count = remaining.get(name) ?? 0;
		remaining.delete(name);

		if (count > 0) {
			const noun = count === 1 ? activity.noun : (activity.plural ?? `${activity.noun}s`);
			phrases.push(`${activity.verb} ${count} ${noun}`);
		}
	}

	const otherCount = [...remaining.values()].reduce((total, count) => total + count, 0);

	if (otherCount > 0) phrases.push(`used ${otherCount} ${otherCount === 1 ? 'tool' : 'tools'}`);

	const summary = phrases.map((phrase) => phrase[0].toUpperCase() + phrase.slice(1)).join('; ');

	return summary ? summary : hasPolls ? 'Polled tool calls' : undefined;
}
