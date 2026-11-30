import {
	BookOpen,
	Bot,
	Camera,
	CircleQuestionMark,
	CreditCard,
	Download,
	FileCode,
	FileDiff,
	FileText,
	FolderOpen,
	GitPullRequest,
	Globe,
	Hourglass,
	ListChecks,
	NotebookPen,
	PackageSearch,
	Plug,
	Receipt,
	ScrollText,
	Save,
	Search,
	SquareTerminal,
	Terminal,
	TextSearch,
	Trash2,
	Wrench,
	Unplug,
	type LucideIcon
} from 'lucide-react';

export function toolKindIcon(kind: string): LucideIcon {
	switch (kind) {
		case 'apply_patch':
			return FileDiff;
		case 'ask_question':
			return CircleQuestionMark;
		case 'await_question':
		case 'poll_question':
		case 'poll_checkout':
			return Hourglass;
		case 'spawn_subagent':
		case 'control_subagent':
		case 'poll_subagent':
			return Bot;
		case 'list_subagents':
		case 'list_threads':
		case 'list_subagent_models':
			return ListChecks;
		case 'download_threads':
			return Download;
		case 'check_docs':
			return BookOpen;
		case 'bind_artifact':
		case 'transfer_artifact':
		case 'add_artifact':
		case 'create_artifact':
			return FileCode;
		case 'delete_artifact':
			return Trash2;
		case 'save_artifact':
			return Save;
		case 'exec_command':
		case 'exec_cmd':
			return Terminal;
		case 'control_command':
		case 'control_cmd':
		case 'poll_command':
		case 'poll_cmd':
			return SquareTerminal;
		case 'get_workspace_instructions':
			return ScrollText;
		case 'card_checkout':
			return CreditCard;
		case 'report_order':
			return Receipt;
		case 'read_skill':
			return NotebookPen;
		case 'scrape_url':
			return Globe;
		case 'screenshot_url':
			return Camera;
		case 'set_cwd':
			return FolderOpen;
		case 'link_prs':
		case 'poll_pr':
			return GitPullRequest;
		case 'edit_artifact':
		case 'list_artifacts':
		case 'update_artifact':
		case 'parse_file':
			return FileText;
		case 'web_search':
			return Search;
		case 'lookup_parts':
			return PackageSearch;
		case 'service_search':
		case 'search_connectors':
		case 'search_integrations':
			return TextSearch;
		case 'service_describe':
		case 'service_tool_describe':
			return BookOpen;
		case 'service_call':
			return Plug;
		case 'request_connector':
		case 'request_integration':
			return Unplug;
		case 'write_stdin':
			return SquareTerminal;
		default:
			return Wrench;
	}
}
