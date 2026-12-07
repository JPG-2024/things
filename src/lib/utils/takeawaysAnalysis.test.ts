import { describe, expect, test } from 'bun:test';
import { analyzeTakeaways, type AnalyzeTakeawaysOptions } from './windowAnalysis';
import type { TakeawaysProcessor } from '@/runners/shared/processors';

const BODY = 'a'.repeat(1000);

function contextError(): Error {
	return new Error('exceed_context_size_error: prompt exceeds the available context size');
}

interface StubStats {
	windowCalls: number;
	mergeCalls: number;
}

/** Processor stub: every call returns a partial, the final merge streams. */
function stubProcessor(
	stats: StubStats,
	options: { climbOnWholeBody?: boolean } = {}
): TakeawaysProcessor {
	return {
		processChunk: async (text) => {
			stats.windowCalls++;
			if (options.climbOnWholeBody && text.length > 900) throw contextError();
			return { takeaways: `window ${text.length}` };
		},
		combineChunks: async (results, stream) => {
			stats.mergeCalls++;
			stream?.onToken?.('- ');
			stream?.onToken?.('takeaway');
			return { takeaways: results.length ? '- takeaway' : '' };
		}
	};
}

describe('analyzeTakeaways', () => {
	test('streams the final merge and reports window progress', async () => {
		const stats: StubStats = { windowCalls: 0, mergeCalls: 0 };
		const tokens: string[] = [];
		const attempts: number[] = [];
		const progress: Array<[number, number]> = [];
		const options: AnalyzeTakeawaysOptions = {
			divisor: 2,
			processor: stubProcessor(stats),
			onAttempt: (total) => attempts.push(total),
			onWindow: (_window, index, total) => progress.push([index, total]),
			onFinalToken: (token) => tokens.push(token)
		};

		const result = await analyzeTakeaways(BODY, options);

		expect(attempts).toEqual([2]);
		expect(progress.map(([index]) => index)).toEqual([0, 1]);
		expect(tokens).toEqual(['- ', 'takeaway']);
		expect(stats.mergeCalls).toBe(1);
		expect(result.summary).toBe('- takeaway');
		expect(result.divisor).toBe(2);
		expect(result.windows[0].data).toMatchObject({ analysisType: 'takeaways' });
	});

	test('level 1 runs a whole-body window pass, then streams the merge', async () => {
		const stats: StubStats = { windowCalls: 0, mergeCalls: 0 };
		const tokens: string[] = [];
		const result = await analyzeTakeaways(BODY, {
			divisor: 1,
			processor: stubProcessor(stats),
			onFinalToken: (token) => tokens.push(token)
		});

		expect(stats.windowCalls).toBe(1);
		expect(stats.mergeCalls).toBe(1);
		expect(tokens).toEqual(['- ', 'takeaway']);
		expect(result.summary).toBe('- takeaway');
		expect(result.divisor).toBe(1);
		expect(result.windows).toHaveLength(1);
		expect(result.windows[0].data).toMatchObject({
			summary: 'window 1000',
			analysisType: 'takeaways'
		});
	});

	test('climbs the ladder on a context overflow and restarts the attempt', async () => {
		const stats: StubStats = { windowCalls: 0, mergeCalls: 0 };
		const attempts: number[] = [];
		const result = await analyzeTakeaways(BODY, {
			divisor: 1,
			processor: stubProcessor(stats, { climbOnWholeBody: true }),
			onAttempt: (total) => attempts.push(total)
		});

		expect(attempts).toEqual([1, 2]);
		expect(result.divisor).toBe(2);
		expect(stats.mergeCalls).toBe(1);
		expect(result.summary).toBe('- takeaway');
	});
});
