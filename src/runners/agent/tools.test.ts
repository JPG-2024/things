import { describe, expect, test } from 'bun:test';
import type { WebStoreArticleRecord } from '@/stores/webStore';
import type { RawContentMatch } from '@/lib/utils/rawContent';
import { createAgentTools, type AgentToolDeps } from './tools';

function article(createdAt: number): WebStoreArticleRecord {
	return {
		id: `id-${createdAt}`,
		url: null,
		createdAt,
		title: `Article ${createdAt}`,
		thumbnail: null,
		directory: null,
		mediaDirectory: null,
		profile: null,
		domain: null,
		mainColor: null,
		primaryColor: null,
		updatedAt: createdAt,
		profilePicture: null,
		viewed: false,
		date: null,
		summary: null,
		analysisDivisor: null,
		mode: null,
		favoritedAt: null
	};
}

function match(
	url: string,
	createdAt: number,
	overrides: Partial<RawContentMatch> = {}
): RawContentMatch {
	return {
		url,
		before: 'before ',
		matchText: 'needle',
		after: ' after',
		article: article(createdAt),
		...overrides
	};
}

function fakeDeps(
	matches: Record<string, RawContentMatch[]>,
	body: string | null = null,
	calls: Array<{ pattern: string; contextChars: number }> = []
): AgentToolDeps {
	return {
		searchRawContent: async (pattern, contextChars) => {
			calls.push({ pattern, contextChars });
			return matches[pattern] ?? [];
		},
		readRawContent: async () => body
	};
}

describe('createAgentTools', () => {
	test('normalizes patterns: trims, drops short/duplicate, caps at 5', async () => {
		const calls: Array<{ pattern: string; contextChars: number }> = [];
		const tools = createAgentTools(fakeDeps({}, null, calls));

		const result = await tools.search_raw_content.execute({
			patterns: ['  nvidia  ', 'ab', 'NVIDIA', 'data centers', 'riesgos', 'llm', 'otro', 'finanzas']
		});

		expect(calls).toEqual(
			['nvidia', 'data centers', 'riesgos', 'llm', 'otro'].map((pattern) => ({
				pattern,
				contextChars: 60
			}))
		);
		expect(result.text).toContain('only the first 5 patterns were used');
	});

	test('a non-array patterns argument is a logical result, not a throw', async () => {
		let searched = false;
		const tools = createAgentTools({
			searchRawContent: async () => {
				searched = true;
				return [];
			},
			readRawContent: async () => null
		});

		const result = await tools.search_raw_content.execute({ patterns: 'nvidia' });

		expect(result.ok).toBe(true);
		expect(result.text).toContain('patterns must be an array of strings');
		expect(result.text).toContain('{"patterns":');
		expect(searched).toBe(false);
	});

	test('merges by URL, keeps the first pattern match and sorts by created_at desc', async () => {
		const tools = createAgentTools(
			fakeDeps({
				'first pattern': [match('https://a', 100, { matchText: 'first hit' })],
				'second pattern': [
					match('https://a', 999, { matchText: 'second hit' }),
					match('https://b', 300)
				]
			})
		);

		const result = await tools.search_raw_content.execute({
			patterns: ['first pattern', 'second pattern']
		});

		expect(result.text).toContain('3 coincidencias. Artículos con coincidencia: 2.');
		expect(result.text).toContain('"first pattern" → 1 | "second pattern" → 2');
		expect(result.text).toContain('«first hit»');
		expect(result.text).not.toContain('«second hit»');
		expect(result.text.indexOf('https://b')).toBeLessThan(result.text.indexOf('https://a'));
	});

	test('caps at 15 results but reports the real total', async () => {
		const alpha = Array.from({ length: 10 }, (_, i) => match(`https://alpha-${i}`, i));
		const beta = Array.from({ length: 10 }, (_, i) => match(`https://beta-${i}`, i));
		const tools = createAgentTools(fakeDeps({ alpha, beta }));

		const result = await tools.search_raw_content.execute({ patterns: ['alpha', 'beta'] });

		expect(result.text).toContain(
			'15 de 20 coincidencias (cap aplicado). Artículos con coincidencia: 20.'
		);
		expect(result.text.match(/^- https:\/\//gm)?.length).toBe(15);
	});

	test('snippets stay within the cap without cutting the match', async () => {
		const tools = createAgentTools(
			fakeDeps({
				needle: [
					match('https://a', 1, {
						before: 'a'.repeat(200),
						after: 'b'.repeat(200),
						matchText: 'the needle'
					})
				]
			})
		);

		const result = await tools.search_raw_content.execute({ patterns: ['needle'] });
		const snippet =
			result.text
				.split('\n')
				.find((line) => line.startsWith('  '))
				?.slice(2) ?? '';

		expect(snippet).toContain('«the needle»');
		// 300 chars of before/match/after, plus the two guillemets.
		expect(Array.from(snippet).length).toBeLessThanOrEqual(302);
	});

	test('read_raw_content reports a missing body and truncates a long one', async () => {
		const missing = createAgentTools(fakeDeps({}, null));
		expect((await missing.read_raw_content.execute({ url: 'https://a' })).text).toContain(
			'No hay cuerpo guardado'
		);

		const long = createAgentTools(fakeDeps({}, 'x'.repeat(12_500)));
		const result = await long.read_raw_content.execute({ url: 'https://a' });
		expect(result.text).toContain('[…truncado: 12500 chars;');
		expect(result.text.startsWith('x'.repeat(12_000))).toBe(true);
	});

	test('a failing search propagates as infrastructure failure', async () => {
		const tools = createAgentTools({
			searchRawContent: async () => {
				throw new Error('invoke failed');
			},
			readRawContent: async () => null
		});

		expect(tools.search_raw_content.execute({ patterns: ['needle'] })).rejects.toThrow(
			'invoke failed'
		);
	});
});
