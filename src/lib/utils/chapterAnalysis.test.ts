import { describe, expect, test } from 'bun:test';
import type { ChapterSummaryProcessor } from '@/runners/shared/processors/types';
import type { YouTubeChapter } from '@/types/youtube.types';

const chapters: YouTubeChapter[] = [
	{ title: 'Intro', start_time: 0, end_time: 5, start_offset: 0, end_offset: 5 },
	{ title: 'Missing', start_time: 5, end_time: 10 },
	{ title: 'Body', start_time: 10, end_time: null, start_offset: 6, end_offset: 16 }
];
const body = 'Hello there body';

function fakeProcessor(log: string[]) {
	let finalCalls = 0;
	const processor: ChapterSummaryProcessor = {
		processChapter: async (chapter) => {
			log.push(`${chapter.title}:${chapter.text}`);
			return { summary: `summary of ${chapter.title}` };
		},
		combineChapters: async (results, options) => {
			finalCalls += 1;
			options?.onToken?.('final ');
			options?.onToken?.('summary');
			return { summary: results.map((result) => result.summary).join('\n') };
		}
	};
	return { processor, finalCalls: () => finalCalls };
}

describe('chapter analysis', () => {
	test('builds slices only for chapters with text, keeping original indices', async () => {
		const { buildChapterSlices } = await import('./chapterAnalysis');

		const slices = buildChapterSlices(body, chapters);

		expect(slices.map((slice) => slice.index)).toEqual([0, 2]);
		expect(slices.map((slice) => slice.text)).toEqual(['Hello', 'there body']);
	});

	test('summarizes chapters in order and combines them into the final summary', async () => {
		const log: string[] = [];
		const { processor, finalCalls } = fakeProcessor(log);
		const { buildChapterSlices, runChapterSlices } = await import('./chapterAnalysis');
		const events: string[] = [];
		const tokens: string[] = [];
		const slices = buildChapterSlices(body, chapters);

		const result = await runChapterSlices(processor, slices, {
			onChapterStart: (index, done, total) => events.push(`start:${index}:${done}/${total}`),
			onChapterSummary: (index, _summary, done, total) =>
				events.push(`summary:${index}:${done}/${total}`),
			onFinalStart: () => events.push('final-start'),
			onFinalToken: (token) => tokens.push(token)
		});

		expect(log).toEqual(['Intro:Hello', 'Body:there body']);
		expect(finalCalls()).toBe(1);
		expect(events).toEqual([
			'start:0:0/2',
			'summary:0:1/2',
			'start:2:1/2',
			'summary:2:2/2',
			'final-start'
		]);
		expect(tokens).toEqual(['final ', 'summary']);
		expect(result.summaries).toEqual([
			{ index: 0, summary: 'summary of Intro' },
			{ index: 2, summary: 'summary of Body' }
		]);
		expect(result.summary).toBe('summary of Intro\nsummary of Body');
	});

	test('rejects an empty slice list', async () => {
		const log: string[] = [];
		const { processor } = fakeProcessor(log);
		const { runChapterSlices } = await import('./chapterAnalysis');

		await expect(runChapterSlices(processor, [])).rejects.toThrow(
			'No chapters with transcript text available'
		);
	});

	test('summarizes a single chapter without a final merge', async () => {
		const log: string[] = [];
		const { processor, finalCalls } = fakeProcessor(log);
		const { summarizeChapterWithProcessor } = await import('./chapterAnalysis');

		const summary = await summarizeChapterWithProcessor(processor, {
			title: 'Body',
			text: 'there body'
		});

		expect(summary).toBe('summary of Body');
		expect(log).toEqual(['Body:there body']);
		expect(finalCalls()).toBe(0);
	});

	test('rejects a single chapter without transcript text', async () => {
		const { analyzeSingleChapter } = await import('./chapterAnalysis');

		await expect(analyzeSingleChapter(body, chapters[1])).rejects.toThrow('has no transcript text');
	});
});
