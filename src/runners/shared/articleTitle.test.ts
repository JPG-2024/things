import { test, expect } from 'bun:test';
import { resolveArticleTitle } from '@/runners/shared/articleTitle';

test('stored title always wins over fresh scrape and fallback', () => {
	expect(
		resolveArticleTitle({
			storedTitle: 'Stored title',
			scrapedTitle: 'Fresh scraped title',
			fallbackTitle: 'Fallback title'
		})
	).toBe('Stored title');
});

test('fresh scraped title wins over the caller/source fallback', () => {
	expect(
		resolveArticleTitle({
			storedTitle: null,
			scrapedTitle: ' Watch page title ',
			fallbackTitle: 'Channel title'
		})
	).toBe('Watch page title');
});

test('fallback is used when there is no stored or scraped title', () => {
	expect(
		resolveArticleTitle({
			storedTitle: '   ',
			scrapedTitle: null,
			fallbackTitle: ' Readability title '
		})
	).toBe('Readability title');
});
