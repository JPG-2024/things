/**
 * The chapter-summary processor: one brief summary call per video chapter,
 * then one final merge call over the joined chapter summaries.
 *
 * Mirrors `windowSummary` but consumes chapters directly instead of splitting
 * the body, and keeps its own per-chapter prompts. The final merge reuses the
 * article summary prompts so the persisted final block reads like any other.
 */
import { chatCompletions } from '@/lib/utils/inference/chat-completions-provider';
import { assistantAnswerText } from '@/lib/utils/inference/assistant-text';
import { promptState } from '@/stores/promptStore.svelte';
import {
	ANALYSIS_COMPLETION_OPTIONS,
	DEFAULT_DYNAMIC_MODEL
} from '@/lib/utils/inference/constants';
import type {
	ChapterSummaryChunkData,
	ChapterSummaryFinal,
	ChapterSummaryInput,
	ChapterSummaryProcessorConfig,
	ChapterSummaryProcessorDef,
	CombineOptions
} from './types';

function stitchSummaries(results: ChapterSummaryChunkData[]): string {
	return results
		.map((result) => result.summary.trim())
		.filter(Boolean)
		.join('\n\n');
}

export const chapterSummaryProcessor: ChapterSummaryProcessorDef = {
	type: 'chapterSummary',
	build: (config: ChapterSummaryProcessorConfig) => {
		const model = config.model ?? DEFAULT_DYNAMIC_MODEL;
		const completionOptions = {
			...ANALYSIS_COMPLETION_OPTIONS,
			...config.completionOptions,
			model
		};

		const summarizeChapter = async (chapter: ChapterSummaryInput): Promise<string> => {
			const response = await chatCompletions({
				...completionOptions,
				stream: false,
				messages: [
					{ role: 'system', content: promptState.resolve('chapterSystem') },
					{
						role: 'user',
						content: `${promptState.resolve('chapterUser')}\n\n${chapter.title ? `# ${chapter.title}\n\n` : ''}${chapter.text}`
					}
				]
			});
			return assistantAnswerText(response).trim();
		};

		const finalBlock = async (
			text: string,
			options?: { signal?: AbortSignal; onToken?: (token: string) => void }
		): Promise<string> => {
			const response = await chatCompletions(
				{
					...completionOptions,
					stream: false,
					messages: [
						{ role: 'system', content: promptState.resolve('windowSystem') },
						{
							role: 'user',
							content: `${promptState.resolve('finalUser')}\n\n${text}`
						}
					]
				},
				{
					signal: options?.signal,
					...(options?.onToken ? { onToken: options.onToken } : {})
				}
			);
			return assistantAnswerText(response).trim();
		};

		return {
			processChapter: async (chapter: ChapterSummaryInput): Promise<ChapterSummaryChunkData> => {
				const summary = await summarizeChapter(chapter);
				return { summary };
			},
			combineChapters: async (
				results: ChapterSummaryChunkData[],
				options?: CombineOptions
			): Promise<ChapterSummaryFinal> => {
				const combined = stitchSummaries(results);
				if (!combined) return { summary: '' };

				try {
					const summary = await finalBlock(combined, options);
					// An empty answer keeps the stitched chapter summaries instead
					// of losing the run.
					return { summary: summary || combined };
				} catch (error) {
					// An aborted run must propagate so the caller can stop cleanly;
					// any other failure keeps the stitched summaries on screen.
					if (error instanceof DOMException && error.name === 'AbortError') throw error;
					console.warn('[chapterSummary] final combine failed, keeping stitched summaries', error);
					return { summary: combined };
				}
			}
		};
	}
};
