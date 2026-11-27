import type { LlamaChatToolCall } from './llama-completions';

/**
 * Streamed tool-call deltas do not always repeat `function.name`: llama.cpp
 * sends it with the first chunk and later chunks carry only argument fragments
 * (or an empty name). An empty name must never erase one already accumulated.
 */
export function mergeToolCallDelta(
	target: LlamaChatToolCall,
	delta: LlamaChatToolCall
): LlamaChatToolCall {
	const deltaName = delta.function?.name;
	const name = deltaName && deltaName.trim() ? deltaName : (target.function?.name ?? '');
	return {
		id: delta.id ?? target.id,
		type: delta.type ?? target.type,
		index: delta.index ?? target.index,
		function: {
			name,
			arguments: `${target.function?.arguments ?? ''}${delta.function?.arguments ?? ''}`
		}
	};
}
