import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

let lastCall: { command: string; args?: Record<string, unknown> } | null = null;
let handler: () => unknown = () => ({});

mock.module('@tauri-apps/api/core', () => ({
	invoke: async (command: string, args?: Record<string, unknown>) => {
		lastCall = { command, args };
		return handler();
	}
}));

const { extractArticle, extractLinks } = await import('./articleExtractor');

afterEach(() => {
	lastCall = null;
	handler = () => ({});
});

afterAll(() => {
	mock.restore();
});

describe('extractArticle', () => {
	test('calls the extract command and returns the trimmed title and markdown body', async () => {
		handler = () => ({ title: '  Write Like You Talk  ', content: '# Intro\n\nBody.' });

		const article = await extractArticle('https://example.com/post');

		expect(article).toEqual({
			title: 'Write Like You Talk',
			content: '# Intro\n\nBody.',
			image: null
		});
		expect(lastCall).toEqual({
			command: 'extract_web_article',
			args: { url: 'https://example.com/post' }
		});
	});

	test('returns the trimmed metadata image, or null when the page has none', async () => {
		handler = () => ({ title: 'T', content: 'Body.', image: '  /img/cover.jpg  ' });
		expect(await extractArticle('https://example.com/post')).toEqual({
			title: 'T',
			content: 'Body.',
			image: '/img/cover.jpg'
		});

		handler = () => ({ title: 'T', content: 'Body.', image: '   ' });
		expect((await extractArticle('https://example.com/post')).image).toBeNull();

		handler = () => ({ title: 'T', content: 'Body.' });
		expect((await extractArticle('https://example.com/post')).image).toBeNull();
	});

	test('returns a null title when the page has none', async () => {
		handler = () => ({ title: null, content: 'Body.' });

		expect((await extractArticle('https://example.com/post')).title).toBeNull();
	});

	test('surfaces the backend error verbatim', async () => {
		handler = () => {
			throw 'Host "x" could not be resolved';
		};

		await expect(extractArticle('https://example.com/post')).rejects.toBe(
			'Host "x" could not be resolved'
		);
	});

	test('rejects a successful result without content', async () => {
		handler = () => ({ title: 'Empty' });

		await expect(extractArticle('https://example.com/post')).rejects.toThrow(
			'Web extractor returned no content'
		);
	});

	test('rejects a whitespace-only body', async () => {
		handler = () => ({ title: 'Empty', content: '   \n ' });

		await expect(extractArticle('https://example.com/post')).rejects.toThrow(
			'Web extractor returned no content'
		);
	});
});

describe('extractLinks', () => {
	test('calls the link command and trims descriptions', async () => {
		handler = () => [
			{ url: 'https://example.com/related', description: '  Related post  ' },
			{ url: 'https://example.com/other', description: '   ' }
		];

		const links = await extractLinks('https://example.com/post');

		expect(links).toEqual([
			{ url: 'https://example.com/related', description: 'Related post' },
			{ url: 'https://example.com/other', description: null }
		]);
		expect(lastCall).toEqual({
			command: 'extract_web_links',
			args: { url: 'https://example.com/post', sameDomain: true }
		});
	});

	test('passes sameDomain: false when external links are requested', async () => {
		handler = () => [];

		await extractLinks('https://example.com/post', { sameDomain: false });

		expect(lastCall).toEqual({
			command: 'extract_web_links',
			args: { url: 'https://example.com/post', sameDomain: false }
		});
	});

	test('passes a trimmed containerSelector and omits it when empty', async () => {
		handler = () => [];

		await extractLinks('https://example.com/post', { containerSelector: ' #main ' });
		expect(lastCall).toEqual({
			command: 'extract_web_links',
			args: {
				url: 'https://example.com/post',
				sameDomain: true,
				containerSelector: '#main'
			}
		});

		await extractLinks('https://example.com/post', { containerSelector: '   ' });
		expect(lastCall).toEqual({
			command: 'extract_web_links',
			args: { url: 'https://example.com/post', sameDomain: true }
		});
	});

	test('drops malformed entries', async () => {
		handler = () => [
			{ url: 'https://example.com/related', description: 'Related' },
			{ description: 'No url' },
			{ url: '   ' },
			null
		];

		expect(await extractLinks('https://example.com/post')).toEqual([
			{ url: 'https://example.com/related', description: 'Related' }
		]);
	});

	test('surfaces the backend error verbatim', async () => {
		handler = () => {
			throw 'No main content extracted from https://example.com/post';
		};

		await expect(extractLinks('https://example.com/post')).rejects.toBe(
			'No main content extracted from https://example.com/post'
		);
	});

	test('rejects a non-array result', async () => {
		handler = () => ({ links: [] });

		await expect(extractLinks('https://example.com/post')).rejects.toThrow(
			'Link extractor returned an unexpected result'
		);
	});
});
