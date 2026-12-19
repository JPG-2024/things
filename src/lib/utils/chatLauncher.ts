import { goto } from '$app/navigation';
import { page } from '$app/state';
import { chatState } from '@/stores/chatStore.svelte';
import { viewState } from '@/stores/viewStore.svelte';
import { resolveChatScope, type ChatScope } from '@/lib/utils/chatScope';

export interface ChatLaunchContext {
	label: string;
	text: string;
}

export interface LaunchChatOptions {
	prompt?: string;
	context?: ChatLaunchContext;
	scope?: ChatScope;
	systemPrompt?: string;
	slotId?: string;
}

/**
 * Opens the chat with a captured scope and, optionally, a first prompt.
 *
 * The scope is resolved here, while the launcher's route is still active: the
 * chat page cannot derive it from `page` once it becomes the current route.
 * `context` is the inline-text variant (clipboard), which travels as hidden
 * scope text instead of a huge user bubble.
 */
export function launchChat(options: LaunchChatOptions = {}): void {
	const slotId = options.slotId ?? 'default';

	const scope: ChatScope = options.context
		? {
				kind: 'text',
				text: options.context.text,
				label: options.context.label,
				systemPrompt: options.systemPrompt
			}
		: {
				...(options.scope ?? resolveChatScope(page.route.id, page.params)),
				systemPrompt: options.systemPrompt ?? options.scope?.systemPrompt
			};

	if (scope.kind === 'article' || scope.kind === 'text') {
		viewState.chatSearchEnabled = true;
		viewState.chatSearchScope = 'view';
	}

	chatState.setScope(slotId, scope);
	viewState.pendingChatPrompt = options.prompt ?? null;
	void goto(`/chat/${slotId}`);
}
