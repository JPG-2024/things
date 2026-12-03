/** Names a finished reasoning trace with a one-line heading. */
import { chatCompletions } from '@/lib/utils/inference/chat-completions-provider';
import { assistantAnswerText } from '@/lib/utils/inference/assistant-text';
import { REASONING_TITLE_SYSTEM_MESSAGE } from '@/lib/utils/inference/prompts';
import { promptState } from '@/stores/promptStore.svelte';
import { viewState } from '@/stores/viewStore.svelte';
import {
	buildReasoningTitleUserMessage,
	clipReasoning,
	composeReasoningTitle
} from './reasoningTitleText';

/**
 * Best-effort heading for one closed segment. Uses the same inference stack as
 * the chat turn, with thinking disabled so it cannot produce a second trace.
 * Returns null when the model has nothing usable; callers keep the label.
 */
export async function generateReasoningTitle({
	text,
	question,
	signal
}: {
	text: string;
	question: string;
	signal: AbortSignal;
}): Promise<string | null> {
	const trace = clipReasoning(text);
	if (!trace) return null;

	const response = await chatCompletions(
		{
			model: viewState.aiModel,
			stream: false,
			reasoning_effort: 'none',
			temperature: 0.1,
			top_p: 0.9,
			max_completion_tokens: 32,
			messages: [
				{ role: 'system', content: REASONING_TITLE_SYSTEM_MESSAGE },
				{
					role: 'user',
					content: buildReasoningTitleUserMessage(
						promptState.resolve('reasoningTitle'),
						question,
						trace
					)
				}
			]
		},
		{ signal }
	);

	return composeReasoningTitle(assistantAnswerText(response), viewState.language) || null;
}
