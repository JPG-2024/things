import { describe, expect, test } from 'bun:test';
import type { WebStoreArticleRecord } from '@/stores/webStore';
import type { RawContentMatch } from '@/lib/utils/rawContent';
import { AGENT_SEARCH_KNOB_DEFAULTS, createAgentTools, type AgentToolDeps } from './tools';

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
	calls: Array<{ pattern: string; contextChars: number }> = [],
	overrides: Partial<AgentToolDeps> = {}
): AgentToolDeps {
	return {
		searchRawContent: async (pattern, contextChars) => {
			calls.push({ pattern, contextChars });
			return matches[pattern] ?? [];
		},
		readRawContent: async () => body,
		readArticle: async () => ({ title: 'Fake title' }),
		extractLinks: async () => [],
		extractArticle: async () => ({ title: null, content: '', image: null }),
		queueTrackDownloads: async (urls) => ({
			added: urls,
			skipped: [],
			pendingCount: urls.length
		}),
		...overrides
	};
}

describe('createAgentTools', () => {
	test('normalizes patterns: trims, drops short/duplicate, caps at 3', async () => {
		const calls: Array<{ pattern: string; contextChars: number }> = [];
		const tools = createAgentTools(fakeDeps({}, null, calls));

		const result = await tools.search_raw_content.execute({
			patterns: ['  nvidia  ', 'ab', 'NVIDIA', 'data centers', 'risks', 'llm', 'other', 'finance']
		});

		expect(calls).toEqual(
			['nvidia', 'data centers', 'risks'].map((pattern) => ({
				pattern,
				contextChars: 60
			}))
		);
		expect(result.text).toContain('only the first 3 patterns were used');
	});

	test('a non-array patterns argument is a logical result, not a throw', async () => {
		let searched = false;
		const tools = createAgentTools({
			searchRawContent: async () => {
				searched = true;
				return [];
			},
			readRawContent: async () => null,
			readArticle: async () => null,
			extractLinks: async () => [],
			extractArticle: async () => ({ title: null, content: '', image: null }),
			queueTrackDownloads: async () => ({ added: [], skipped: [], pendingCount: 0 })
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

		expect(result.text).toContain('3 matches. Articles with a match: 2.');
		expect(result.text).toContain('"first pattern" → 1 | "second pattern" → 2');
		expect(result.text).toContain('«first hit»');
		expect(result.text).not.toContain('«second hit»');
		expect(result.text.indexOf('https://b')).toBeLessThan(result.text.indexOf('https://a'));
		expect(result.sources).toEqual([
			{
				url: 'https://b',
				title: 'Article 300',
				snippet: 'before «needle» after',
				profileId: null
			},
			{
				url: 'https://a',
				title: 'Article 100',
				snippet: 'before «first hit» after',
				profileId: null
			}
		]);
	});

	test('caps at 15 results but reports the real total', async () => {
		const alpha = Array.from({ length: 10 }, (_, i) => match(`https://alpha-${i}`, i));
		const beta = Array.from({ length: 10 }, (_, i) => match(`https://beta-${i}`, i));
		const tools = createAgentTools(fakeDeps({ alpha, beta }));

		const result = await tools.search_raw_content.execute({ patterns: ['alpha', 'beta'] });

		expect(result.text).toContain('15 of 20 matches (cap applied). Articles with a match: 20.');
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

	test('knobs override the search and read caps', async () => {
		const calls: Array<{ pattern: string; contextChars: number }> = [];
		const tools = createAgentTools(
			fakeDeps(
				{
					needle: [
						match('https://a', 1, {
							before: 'a'.repeat(50),
							after: 'b'.repeat(50)
						})
					]
				},
				'body'.repeat(100),
				calls
			)
		);

		const search = await tools.search_raw_content.execute(
			{ patterns: ['needle'] },
			{
				knobs: {
					...AGENT_SEARCH_KNOB_DEFAULTS,
					contextChars: 123,
					snippetCapChars: 20,
					resultCap: 1,
					readBodyCapChars: 1000
				}
			}
		);
		expect(calls[0]).toEqual({ pattern: 'needle', contextChars: 123 });
		// Snippet cap 20 chars + match (6) can only keep 14 of the 100 context
		// chars; the guillemets are on top of the cap.
		const snippet = search.text.split('\n').find((line) => line.startsWith('  ')) ?? '';
		expect(Array.from(snippet.slice(2)).length).toBeLessThanOrEqual(22);
		expect(search.text).toContain('«needle»');
		expect(search.text).not.toContain('a'.repeat(50));

		const read = await tools.read_raw_content.execute(
			{ url: 'https://a' },
			{
				knobs: {
					...AGENT_SEARCH_KNOB_DEFAULTS,
					contextChars: 60,
					snippetCapChars: 300,
					resultCap: 15,
					readBodyCapChars: 10
				}
			}
		);
		expect(read.text).toContain('[truncated: 400 chars');
		expect(read.sources?.[0]?.snippet?.length).toBe(300); // snippet cap, not the read cap
	});

	test('require: all intersects patterns and shows each per-pattern snippet', async () => {
		const tools = createAgentTools(
			fakeDeps({
				alpha: [match('https://a', 300), match('https://b', 200)],
				beta: [match('https://b', 200), match('https://c', 100)]
			})
		);

		const result = await tools.search_raw_content.execute({
			patterns: ['alpha', 'beta'],
			require: 'all'
		});

		expect(result.text).toContain(
			'1 articles contain all patterns (out of 4 matches per pattern).'
		);
		expect(result.text).toContain('- https://b');
		expect(result.text).not.toContain('- https://a');
		expect(result.text).not.toContain('- https://c');
		expect(result.text).toContain('  "alpha": before «needle» after');
		expect(result.text).toContain('  "beta": before «needle» after');
		expect(result.sources?.map((source) => source.url)).toEqual(['https://b']);
	});

	test('an invalid require value is a logical result with the expected schema', async () => {
		let searched = false;
		const tools = createAgentTools({
			searchRawContent: async () => {
				searched = true;
				return [];
			},
			readRawContent: async () => null,
			readArticle: async () => null,
			extractLinks: async () => [],
			extractArticle: async () => ({ title: null, content: '', image: null }),
			queueTrackDownloads: async () => ({ added: [], skipped: [], pendingCount: 0 })
		});

		const result = await tools.search_raw_content.execute({
			patterns: ['alpha'],
			require: 'maybe'
		});

		expect(result.text).toContain('require must be "any" or "all"');
		expect(result.text).toContain('"require"');
		expect(searched).toBe(false);
	});

	test('the tool description teaches how to combine two words', () => {
		const tools = createAgentTools(fakeDeps({}));
		const description = tools.search_raw_content.schema.function.description ?? '';
		expect(description).toContain('require: "all"');
		expect(description).toContain('two concepts');
	});

	test('read_raw_content reports a missing body and truncates a long one', async () => {
		const missing = createAgentTools(fakeDeps({}, null));
		expect((await missing.read_raw_content.execute({ url: 'https://a' })).text).toContain(
			'No saved body'
		);

		const long = createAgentTools(fakeDeps({}, 'x'.repeat(12_500)));
		const result = await long.read_raw_content.execute({ url: 'https://a' });
		expect(result.text).toContain('[truncated: 12500 chars;');
		expect(result.text).toContain(`Source: https://a — Fake title\n${'x'.repeat(12_000)}`);
		expect(result.sources).toEqual([
			{
				url: 'https://a',
				title: 'Fake title',
				snippet: 'x'.repeat(300),
				profileId: null
			}
		]);
	});

	test('a failing search propagates as infrastructure failure', async () => {
		const tools = createAgentTools({
			searchRawContent: async () => {
				throw new Error('invoke failed');
			},
			readRawContent: async () => null,
			readArticle: async () => null,
			extractLinks: async () => [],
			extractArticle: async () => ({ title: null, content: '', image: null }),
			queueTrackDownloads: async () => ({ added: [], skipped: [], pendingCount: 0 })
		});

		expect(tools.search_raw_content.execute({ patterns: ['needle'] })).rejects.toThrow(
			'invoke failed'
		);
	});
});

describe('extract_web_links', () => {
	test('lists the links with their descriptions and does not create sources', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractLinks: async () => [
					{ url: 'https://example.com/a', description: 'First post' },
					{ url: 'https://example.com/b', description: null }
				]
			})
		);

		const result = await tools.extract_web_links.execute({ url: 'https://example.com' });

		expect(result.text).toContain('2 links from the same domain.');
		expect(result.text).toContain('- https://example.com/a — First post');
		expect(result.text).toContain('- https://example.com/b — (no description)');
		expect(result.text).toContain('read_web_page(url)');
		expect(result.sources).toBeUndefined();
	});

	test('caps the listed links with the knob', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractLinks: async () => [
					{ url: 'https://example.com/a', description: 'A' },
					{ url: 'https://example.com/b', description: 'B' }
				]
			})
		);

		const result = await tools.extract_web_links.execute(
			{ url: 'https://example.com' },
			{ knobs: { ...AGENT_SEARCH_KNOB_DEFAULTS, linksResultCap: 1 } }
		);

		expect(result.text).toContain('1 of 2 links from the same domain (cap applied).');
		expect(result.text).toContain('- https://example.com/a — A');
		expect(result.text).not.toContain('- https://example.com/b');
	});

	test('sameDomain: false requests external links and labels the result accordingly', async () => {
		const calls: Array<{ sameDomain?: boolean }> = [];
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractLinks: async (_url, options) => {
					calls.push(options ?? {});
					return [{ url: 'https://other.com/post', description: 'External' }];
				}
			})
		);

		const result = await tools.extract_web_links.execute({
			url: 'https://example.com',
			sameDomain: false
		});

		expect(calls).toEqual([{ sameDomain: false }]);
		expect(result.text).toContain('1 links.');
		expect(result.text).not.toContain('same domain');
	});

	test('forwards containerSelector and sameDomain to the extractor', async () => {
		const calls: Array<{ sameDomain?: boolean; containerSelector?: string }> = [];
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractLinks: async (_url, options) => {
					calls.push(options ?? {});
					return [{ url: 'https://example.com/a', description: 'A' }];
				}
			})
		);

		await tools.extract_web_links.execute({
			url: 'https://example.com',
			sameDomain: false,
			containerSelector: ' #content '
		});

		expect(calls).toEqual([{ sameDomain: false, containerSelector: '#content' }]);
	});

	test('reports an empty list and a missing url as logical results', async () => {
		const tools = createAgentTools(fakeDeps({}));

		const empty = await tools.extract_web_links.execute({ url: 'https://example.com' });
		expect(empty.text).toContain('No links from the same domain found');

		const missing = await tools.extract_web_links.execute({});
		expect(missing.text).toContain('Missing page URL');
	});

	test('a scrape failure is a logical result, not a throw', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractLinks: async () => {
					throw new Error('Refusing to fetch private/loopback host');
				}
			})
		);

		const result = await tools.extract_web_links.execute({ url: 'http://127.0.0.1' });

		expect(result.ok).toBe(true);
		expect(result.text).toContain('Could not extract links');
		expect(result.text).toContain('Refusing to fetch private/loopback host');
	});
});

describe('read_web_page', () => {
	test('returns the markdown body as one source with the extracted title', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractArticle: async () => ({
					title: 'Live page',
					content: 'Body of the live page.',
					image: null
				})
			})
		);

		const result = await tools.read_web_page.execute({ url: 'https://example.com/live' });

		expect(result.text).toBe(
			'Source: https://example.com/live — Live page\nBody of the live page.'
		);
		expect(result.sources).toEqual([
			{
				url: 'https://example.com/live',
				title: 'Live page',
				snippet: 'Body of the live page.'
			}
		]);
	});

	test('truncates the body with readBodyCapChars but keeps the snippet cap', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractArticle: async () => ({
					title: null,
					content: 'x'.repeat(12_500),
					image: null
				})
			})
		);

		const result = await tools.read_web_page.execute({ url: 'https://example.com/live' });

		expect(result.text).toContain('[truncated: 12500 chars');
		expect(result.text).toContain(`Source: https://example.com/live\n${'x'.repeat(12_000)}`);
		expect(result.sources?.[0]?.snippet?.length).toBe(300);
	});

	test('a missing url and an extractor failure are logical results', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				extractArticle: async () => {
					throw new Error('No main content extracted');
				}
			})
		);

		expect((await tools.read_web_page.execute({})).text).toContain('Missing page URL');
		expect((await tools.read_web_page.execute({ url: 'https://example.com' })).text).toContain(
			'Could not read'
		);
	});
});

describe('download_tracks', () => {
	test('queues valid track URLs and does not start downloading', async () => {
		const calls: string[][] = [];
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				queueTrackDownloads: async (urls) => {
					calls.push(urls);
					return {
						added: urls,
						skipped: [],
						pendingCount: urls.length
					};
				}
			})
		);

		const result = await tools.download_tracks.execute({
			urls: [' https://www.youtube.com/watch?v=abc ', 'https://youtu.be/def']
		});

		expect(calls).toEqual([['https://www.youtube.com/watch?v=abc', 'https://youtu.be/def']]);
		expect(result.text).toContain('2 tracks queued (2 pending in queue).');
		expect(result.text).toContain('Downloads were queued but not started.');
		expect(result.text).toContain('Download All');
	});

	test('reports invalid URLs, skipped duplicates and ignored entries', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				queueTrackDownloads: async () => ({
					added: ['https://example.com/a'],
					skipped: ['https://example.com/b'],
					pendingCount: 2
				})
			})
		);

		const result = await tools.download_tracks.execute({
			urls: ['https://example.com/a', 'not-a-url', 42, '']
		});

		expect(result.text).toContain('1 track queued (2 pending in queue).');
		expect(result.text).toContain('Already in queue:\n- https://example.com/b');
		expect(result.text).toContain('Invalid URLs ignored: not-a-url');
		expect(result.text).toContain('non-string URL ignored');
	});

	test('malformed arguments are logical results with the schema hint', async () => {
		let queued = false;
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				queueTrackDownloads: async () => {
					queued = true;
					return { added: [], skipped: [], pendingCount: 0 };
				}
			})
		);

		const nonArray = await tools.download_tracks.execute({ urls: 'https://example.com' });
		expect(nonArray.text).toContain('urls must be an array of strings');
		expect(nonArray.text).toContain('{"urls":');

		const invalid = await tools.download_tracks.execute({ urls: ['ftp://example.com/a'] });
		expect(invalid.text).toContain('No valid track URLs.');
		expect(invalid.text).toContain('Invalid URLs ignored: ftp://example.com/a');
		expect(queued).toBe(false);
	});

	test('caps the batch at 25 URLs', async () => {
		const calls: string[][] = [];
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				queueTrackDownloads: async (urls) => {
					calls.push(urls);
					return { added: urls, skipped: [], pendingCount: urls.length };
				}
			})
		);

		const urls = Array.from({ length: 30 }, (_, i) => `https://example.com/${i}`);
		const result = await tools.download_tracks.execute({ urls });

		expect(calls[0]).toHaveLength(25);
		expect(result.text).toContain('only the first 25 URLs were used');
	});

	test('a queue failure is a logical result, not a throw', async () => {
		const tools = createAgentTools(
			fakeDeps({}, null, [], {
				queueTrackDownloads: async () => {
					throw new Error('queue unavailable');
				}
			})
		);

		const result = await tools.download_tracks.execute({ urls: ['https://example.com/a'] });

		expect(result.ok).toBe(true);
		expect(result.text).toContain('Could not queue downloads');
		expect(result.text).toContain('queue unavailable');
	});
});

describe('list_current_articles', () => {
	const list = {
		label: 'music',
		hasMore: false,
		items: [
			{ url: 'https://example.com/a', title: 'Track A' },
			{ url: ' https://example.com/a ', title: 'Duplicate A' },
			{ url: 'raw-123', title: 'Pasted text' },
			{ url: 'https://example.com/b', title: null },
			{ url: 'https://example.com/c', title: '  Track C  ' }
		]
	};

	test('lists downloadable links with titles and skips non-http entries', async () => {
		const tools = createAgentTools(fakeDeps({}));

		const result = await tools.list_current_articles.execute({}, { currentList: list });

		expect(result.text).toContain(
			'Current list "music": 5 loaded articles; 3 downloadable http(s) links.'
		);
		expect(result.text).toContain('Showing 1-3 of 3.');
		expect(result.text).toContain('- https://example.com/a — Track A');
		expect(result.text).toContain('- https://example.com/b — (untitled)');
		expect(result.text).toContain('- https://example.com/c — Track C');
		expect(result.text).not.toContain('raw-123');
		expect(result.text).not.toContain('Duplicate A');
		expect(result.text).toContain('download_tracks(urls)');
	});

	test('caps the page, reports remaining links and supports offset', async () => {
		const tools = createAgentTools(fakeDeps({}));
		const items = Array.from({ length: 5 }, (_, i) => ({
			url: `https://example.com/${i}`,
			title: `Track ${i}`
		}));
		const context = {
			currentList: { label: 'music', hasMore: true, items },
			knobs: { ...AGENT_SEARCH_KNOB_DEFAULTS, currentListCap: 2 }
		};

		const first = await tools.list_current_articles.execute({}, context);
		expect(first.text).toContain(
			'5 loaded articles, more items exist beyond the loaded window; 5 downloadable http(s) links.'
		);
		expect(first.text).toContain('Showing 1-2 of 5.');
		expect(first.text).toContain('call list_current_articles with {"offset": 2}');
		expect(first.text).not.toContain('Track 2');

		const second = await tools.list_current_articles.execute({ offset: 2 }, context);
		expect(second.text).toContain('Showing 3-4 of 5.');
		expect(second.text).toContain('Track 2');
		expect(second.text).toContain('Track 3');

		const last = await tools.list_current_articles.execute({ offset: 4 }, context);
		expect(last.text).toContain('Showing 5-5 of 5.');
		expect(last.text).not.toContain('More links available');
	});

	test('reports a missing list, invalid offset and lists without http links', async () => {
		const tools = createAgentTools(fakeDeps({}));

		const missing = await tools.list_current_articles.execute({});
		expect(missing.text).toBe('No current article list is available in this chat.');

		const invalidOffset = await tools.list_current_articles.execute(
			{ offset: -1 },
			{ currentList: list }
		);
		expect(invalidOffset.text).toContain('offset must be a non-negative integer');

		const rawOnly = await tools.list_current_articles.execute(
			{},
			{ currentList: { label: 'raw', hasMore: false, items: [{ url: 'raw-1', title: 'Note' }] } }
		);
		expect(rawOnly.text).toContain('1 loaded article; 0 downloadable http(s) links.');
		expect(rawOnly.text).toContain('None of the loaded articles has an http(s) URL');
	});
});
