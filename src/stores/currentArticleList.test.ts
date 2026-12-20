import { describe, expect, test } from 'bun:test';
import type { ArticleRecord } from '@/stores/webStore';
import { captureCurrentArticleList, registerCurrentArticleList } from './currentArticleList';

function article(url: string | null, title: string | null = null): ArticleRecord {
	return { id: url ?? 'missing', url, title } as ArticleRecord;
}

describe('currentArticleList', () => {
	test('captures nothing until a list registers', () => {
		expect(captureCurrentArticleList()).toBeNull();
	});

	test('captures a compact url/title projection, deduped and without missing urls', () => {
		const items = [
			article('https://example.com/a', 'A'),
			article(' https://example.com/a ', 'Duplicate'),
			article(null, 'No URL'),
			article('https://example.com/b', null)
		];
		const unregister = registerCurrentArticleList({
			label: () => 'music',
			hasMore: () => true,
			items: () => items
		});

		const snapshot = captureCurrentArticleList();
		expect(snapshot).toEqual({
			label: 'music',
			hasMore: true,
			items: [
				{ url: 'https://example.com/a', title: 'A' },
				{ url: 'https://example.com/b', title: null }
			]
		});
		expect(snapshot?.items[0]).not.toBe(items[0]);

		unregister();
		expect(captureCurrentArticleList()).toBeNull();
	});

	test('an older cleanup never clears a newer registration', () => {
		const first = registerCurrentArticleList({
			label: () => 'first',
			hasMore: () => false,
			items: () => [article('https://example.com/first', 'First')]
		});
		const second = registerCurrentArticleList({
			label: () => 'second',
			hasMore: () => false,
			items: () => [article('https://example.com/second', 'Second')]
		});

		first();
		expect(captureCurrentArticleList()?.label).toBe('second');
		second();
		expect(captureCurrentArticleList()).toBeNull();
	});
});
