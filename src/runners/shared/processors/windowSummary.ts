/**
 * The window-summary processor: one plain-text summary call per window
 * (plus a short title call for the card label) and one final merge call over
 * the joined window summaries.
 *
 * No topics or grammar constraints on summaries: the summary, its label and
 * the article-level entities are the analytics of the MVP runner. The
 * context-overflow ladder lives in `windowAnalysis` and re-runs this processor
 * with smaller windows.
 */
import { chatCompletions } from '@/lib/utils/inference/chat-completions-provider';
import { assistantAnswerText } from '@/lib/utils/inference/assistant-text';
import { parseTitleText } from '@/lib/utils/inference/finalResponse';
import { parseEntitiesResponse, WINDOW_ENTITIES_RESPONSE_FORMAT } from '@/lib/utils/entities';
import { TITLE_SYSTEM_MESSAGE, buildWindowTitleUserMessage } from '@/lib/utils/inference/prompts';
import { promptState } from '@/stores/promptStore.svelte';
import { errorStore } from '@/stores/errorStore.svelte';
import { isContextSizeError } from '@/runners/shared/contextSizeError';
import {
	ANALYSIS_COMPLETION_OPTIONS,
	DEFAULT_DYNAMIC_MODEL,
	DEFAULT_TITLE_COMPLETION_OPTIONS
} from '@/lib/utils/inference/constants';
import type { AnalysisEntity } from '@/types/articleAnalysis.types';
import type {
	CombineOptions,
	WindowSummaryChunkData,
	WindowSummaryFinal,
	WindowSummaryProcessorConfig,
	WindowSummaryProcessorDef
} from './types';

function stitchSummaries(results: WindowSummaryChunkData[]): string {
	return results
		.map((result) => result.summary.trim())
		.filter(Boolean)
		.join('\n\n');
}

export const windowSummaryProcessor: WindowSummaryProcessorDef = {
	type: 'windowSummary',
	build: (config: WindowSummaryProcessorConfig) => {
		const model = config.model ?? DEFAULT_DYNAMIC_MODEL;
		const completionOptions = {
			...ANALYSIS_COMPLETION_OPTIONS,
			...config.completionOptions,
			model
		};

		const summarizeText = async (text: string): Promise<string> => {
			// Read per call, not per build: the prompts are user-editable and a
			// change must reach the next request of an already running analysis.
			const response = await chatCompletions({
				...completionOptions,
				stream: false,
				messages: [
					{ role: 'system', content: promptState.resolve('windowSystem') },
					{
						role: 'user',
						// No glue text: the editor shows the instruction as a whole,
						// so what the model gets must read the same way.
						content: `${promptState.resolve('windowUser')}\n\n${text}`
					}
				]
			});
			return assistantAnswerText(response).trim();
		};

		/**
		 * Extracts article-level named entities from the joined window summaries
		 * through a JSON-schema-constrained call.
		 *
		 * A context overflow is rethrown so the runner's ladder can retry with
		 * smaller windows; any other failure is reported and yields no entities.
		 */
		const extractEntities = async (
			text: string,
			signal?: AbortSignal
		): Promise<AnalysisEntity[]> => {
			try {
				const response = await chatCompletions(
					{
						...completionOptions,
						stream: false,
						response_format: WINDOW_ENTITIES_RESPONSE_FORMAT,
						messages: [
							{ role: 'system', content: promptState.resolve('entitiesSystem') },
							{
								role: 'user',
								content: `${promptState.resolve('entitiesUser')}\n\n${text}`
							}
						]
					},
					{ signal }
				);
				return parseEntitiesResponse(assistantAnswerText(response));
			} catch (error) {
				if (error instanceof DOMException && error.name === 'AbortError') throw error;
				if (isContextSizeError(error)) throw error;
				errorStore.report(error, {
					feature: 'inference',
					userMessage: 'Named-entity extraction failed — the analysis continues without entities',
					context: { stage: 'windowSummary.entities' },
					level: 'warn'
				});
				return [];
			}
		};

		/**
		 * Final block of the run: one call over the stitched window summaries.
		 * Streams when a listener is attached.
		 */
		const finalBlock = async (
			text: string,
			options?: { signal?: AbortSignal; onToken?: (token: string) => void }
		): Promise<string> => {
			const response = await chatCompletions(
				{
					...completionOptions,
					stream: Boolean(options?.onToken),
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

		/**
		 * Short label for one window summary, sized for a card heading.
		 *
		 * The summary travels as `context` (prepended by the provider, never
		 * sent as-is), and a failure only loses the label: the window summary
		 * it describes is already done.
		 */
		const summarizeTitle = async (summary: string): Promise<string | null> => {
			if (!summary.trim()) return null;

			try {
				const response = await chatCompletions({
					...DEFAULT_TITLE_COMPLETION_OPTIONS,
					model,
					n_predict: 64,
					stream: false,
					context: summary,
					messages: [
						{ role: 'system', content: TITLE_SYSTEM_MESSAGE },
						{ role: 'user', content: buildWindowTitleUserMessage() }
					]
				});
				return parseTitleText(assistantAnswerText(response)).trim() || null;
			} catch (error) {
				console.warn('[windowSummary] window title failed', error);
				return null;
			}
		};

		return {
			processChunk: async (chunk: string): Promise<WindowSummaryChunkData> => {
				const summary = await summarizeText(chunk);
				const title = await summarizeTitle(summary);
				return {
					summary,
					...(title ? { title } : {})
				};
			},
			combineChunks: async (
				results: WindowSummaryChunkData[],
				options?: CombineOptions
			): Promise<WindowSummaryFinal> => {
				const combined = stitchSummaries(results);
				if (!combined) return { summary: '', entities: [] };

				const entities = await extractEntities(combined, options?.signal);
				options?.onEntities?.(entities);
				const summary = await finalBlock(combined, options);
				if (!summary) {
					throw new Error('windowSummary final merge returned an empty summary');
				}
				return { summary, entities };
			}
		};
	}
};
