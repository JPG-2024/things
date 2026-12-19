import { test, expect } from 'bun:test';
import { shouldScrapeVideoInfo } from '@/runners/shared/videoInfoScrape';

test('video info is scraped for fresh captures and forced runs without a stored title', () => {
	expect(shouldScrapeVideoInfo({ hasExisting: false, force: false })).toBe(true);
	expect(shouldScrapeVideoInfo({ hasExisting: true, force: true })).toBe(true);
});

test('video info is not scraped when a title is stored or supplied by the caller', () => {
	expect(
		shouldScrapeVideoInfo({
			storedTitle: 'Stored title',
			hasExisting: true,
			force: true
		})
	).toBe(false);
	expect(
		shouldScrapeVideoInfo({
			storedTitle: '   ',
			hasExisting: true,
			force: true
		})
	).toBe(true);
	expect(
		shouldScrapeVideoInfo({
			callerTitle: '  ',
			hasExisting: false,
			force: false
		})
	).toBe(true);
});

test('video info is not scraped for a normal run over an existing titleless row', () => {
	expect(shouldScrapeVideoInfo({ hasExisting: true, force: false })).toBe(false);
});
