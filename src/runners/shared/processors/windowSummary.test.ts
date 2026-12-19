import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { AnalysisEntity } from '@/types/articleAnalysis.types';

type Behavior = 'ok' | 'throw' | 'empty' | 'invalid';

let entitiesBehavior: Behavior = 'ok';
let finalBehavior: Behavior = 'ok';
let finalUserContent = '';
let entityRequestFormat: unknown = null;
let reported: Array<{ feature: string; level?: string }> = [];

mock.module('@/stores/promptStore.svelte', () => ({
	promptState: { resolve: (key: string) => key }
}));

mock.module('@/stores/errorStore.svelte', () => ({
	errorStore: {
		report: (_error: unknown, options: { feature: string; level?: string }) => {
			reported.push(options);
		}
	}
}));

mock.module('@/lib/utils/inference/chat-completions-provider', () => ({
	chatCompletions: async (request: {
		messages: Array<{ role: string; content: string }>;
		response_format?: unknown;
	}) => {
		const content = request.messages.at(-1)?.content ?? '';

		if (content.startsWith('entitiesUser')) {
			entityRequestFormat = request.response_format;
			if (entitiesBehavior === 'throw') throw new Error('entities failed');
			if (entitiesBehavior === 'invalid') {
				return { choices: [{ message: { content: '{not json' } }] };
			}
			return {
				choices: [
					{
						message: {
							content: JSON.stringify({
								entities: [
									{ name: 'Gaza', type: 'LOC' },
									{ name: 'gaza', type: 'LOC' },
									{ name: 'Naciones Unidas', type: 'ORG' }
								]
							})
						}
					}
				]
			};
		}

		if (content.startsWith('finalUser')) {
			finalUserContent = content;
			if (finalBehavior === 'throw') throw new Error('merge failed');
			if (finalBehavior === 'empty') return { choices: [{ message: { content: '  ' } }] };
			return { choices: [{ message: { content: 'synthesized summary' } }] };
		}

		return { choices: [{ message: { content: 'window summary' } }] };
	}
}));

describe('windowSummaryProcessor final merge', () => {
	beforeEach(() => {
		entitiesBehavior = 'ok';
		finalBehavior = 'ok';
		finalUserContent = '';
		entityRequestFormat = null;
		reported = [];
	});

	const results = [{ summary: 'first window summary' }, { summary: 'second window summary' }];

	test('extracts typed article entities from the joined summaries and returns the final summary', async () => {
		const { windowSummaryProcessor } = await import('./windowSummary');
		const processor = windowSummaryProcessor.build({});
		const streamedEntities: AnalysisEntity[][] = [];

		const result = await processor.combineChunks(results, {
			onEntities: (entities) => streamedEntities.push(entities)
		});

		expect(result.summary).toBe('synthesized summary');
		expect(result.entities).toEqual([
			{ name: 'Gaza', type: 'LOC' },
			{ name: 'Naciones Unidas', type: 'ORG' }
		]);
		expect(streamedEntities).toEqual([result.entities]);
		expect(entityRequestFormat).toMatchObject({ type: 'json_schema' });
		expect(finalUserContent).toContain('first window summary\n\nsecond window summary');
	});

	test('reports a failed extraction and continues with no entities', async () => {
		entitiesBehavior = 'throw';
		const { windowSummaryProcessor } = await import('./windowSummary');
		const processor = windowSummaryProcessor.build({});

		const result = await processor.combineChunks(results);

		expect(result.summary).toBe('synthesized summary');
		expect(result.entities).toEqual([]);
		expect(reported).toEqual([expect.objectContaining({ feature: 'inference', level: 'warn' })]);
	});

	test('reports invalid entity JSON and continues with no entities', async () => {
		entitiesBehavior = 'invalid';
		const { windowSummaryProcessor } = await import('./windowSummary');
		const processor = windowSummaryProcessor.build({});

		const result = await processor.combineChunks(results);

		expect(result.summary).toBe('synthesized summary');
		expect(result.entities).toEqual([]);
		expect(reported).toHaveLength(1);
	});

	test('propagates a final merge failure instead of returning joined summaries', async () => {
		finalBehavior = 'throw';
		const { windowSummaryProcessor } = await import('./windowSummary');
		const processor = windowSummaryProcessor.build({});

		await expect(processor.combineChunks(results)).rejects.toThrow('merge failed');
	});

	test('rejects an empty final answer instead of returning joined summaries', async () => {
		finalBehavior = 'empty';
		const { windowSummaryProcessor } = await import('./windowSummary');
		const processor = windowSummaryProcessor.build({});

		await expect(processor.combineChunks(results)).rejects.toThrow(
			'windowSummary final merge returned an empty summary'
		);
	});
});
