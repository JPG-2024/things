import { describe, expect, test } from 'bun:test';
import {
	buildArticleDocumentText,
	buildCategoryQueryViews,
	EMPTY_SAMPLE_TEXT_ERROR,
	normalizeSampleText,
	rankExemplarMatches,
	SAMPLE_TEXT_MAX_LENGTH
} from './categoryText';

describe('buildArticleDocumentText', () => {
	test('composes title and summary', () => {
		expect(buildArticleDocumentText('The economy in 2026', 'Markets and inflation.')).toBe(
			'The economy in 2026 Markets and inflation.'
		);
	});

	test('works with only a title or only a summary', () => {
		expect(buildArticleDocumentText('Only title', '')).toBe('Only title');
		expect(buildArticleDocumentText(null, 'Only summary')).toBe('Only summary');
		expect(buildArticleDocumentText('  ', null)).toBe('');
	});

	test('collapses whitespace and caps the length', () => {
		expect(buildArticleDocumentText('  News \n', 'Line one\n\nLine two')).toBe(
			'News Line one Line two'
		);
		const long = buildArticleDocumentText('Title', 'x'.repeat(SAMPLE_TEXT_MAX_LENGTH + 100));
		expect(long.length).toBe(SAMPLE_TEXT_MAX_LENGTH);
	});
});

describe('buildCategoryQueryViews', () => {
	test('adds the document view followed by unique entity names', () => {
		expect(
			buildCategoryQueryViews({
				title: 'Article',
				summary: 'Summary text',
				entities: [{ name: 'Gaza' }, { name: 'ONU' }, { name: 'Gaza' }, { name: '  ' }]
			})
		).toEqual(['Article Summary text', 'Gaza', 'ONU']);
	});

	test('falls back to entities when there is no document text', () => {
		expect(
			buildCategoryQueryViews({
				title: '',
				summary: null,
				entities: [{ name: 'Climate' }]
			})
		).toEqual(['Climate']);
	});

	test('returns an empty list when there are no usable views', () => {
		expect(buildCategoryQueryViews({ title: '', summary: '', entities: [] })).toEqual([]);
	});
});

describe('normalizeSampleText', () => {
	test('trims and collapses internal whitespace and line breaks', () => {
		expect(normalizeSampleText('  Climate \n\t policy   reform  ')).toEqual({
			ok: true,
			text: 'Climate policy reform',
			textNorm: 'climate policy reform'
		});
	});

	test('produces a case-insensitive dedupe key', () => {
		const first = normalizeSampleText('Kyoto Protocol');
		const second = normalizeSampleText('KYOTO   proTOcol');
		expect(first.ok && second.ok).toBe(true);
		if (first.ok && second.ok) {
			expect(first.textNorm).toBe(second.textNorm);
		}
	});

	test('rejects empty or whitespace-only text', () => {
		expect(normalizeSampleText('')).toEqual({ ok: false, error: EMPTY_SAMPLE_TEXT_ERROR });
		expect(normalizeSampleText(' \n\t ')).toEqual({
			ok: false,
			error: EMPTY_SAMPLE_TEXT_ERROR
		});
	});

	test('accepts exactly the maximum length and rejects one character more', () => {
		const exact = normalizeSampleText('a'.repeat(SAMPLE_TEXT_MAX_LENGTH));
		expect(exact.ok).toBe(true);

		const tooLong = normalizeSampleText('a'.repeat(SAMPLE_TEXT_MAX_LENGTH + 1));
		expect(tooLong.ok).toBe(false);
		if (!tooLong.ok) expect(tooLong.error).toContain(String(SAMPLE_TEXT_MAX_LENGTH));
	});
});

describe('rankExemplarMatches', () => {
	test('keeps the best match per category', () => {
		const ranked = rankExemplarMatches(
			[
				{ categoryId: 'cat-a', distance: 0.2 },
				{ categoryId: 'cat-a', distance: 0.5 },
				{ categoryId: 'cat-b', distance: 0.3 }
			],
			{ topN: 2, minSimilarity: 0.5 }
		);

		expect(ranked).toEqual(['cat-a', 'cat-b']);
	});

	test('filters out categories below the similarity threshold', () => {
		const ranked = rankExemplarMatches(
			[
				{ categoryId: 'cat-a', distance: 0.4 },
				{ categoryId: 'cat-c', distance: 0.9 }
			],
			{ topN: 5, minSimilarity: 0.5 }
		);

		expect(ranked).toEqual(['cat-a']);
	});

	test('sorts by descending similarity and slices to topN', () => {
		const ranked = rankExemplarMatches(
			[
				{ categoryId: 'cat-a', distance: 0.5 },
				{ categoryId: 'cat-b', distance: 0.1 },
				{ categoryId: 'cat-c', distance: 0.3 }
			],
			{ topN: 2, minSimilarity: 0 }
		);

		expect(ranked).toEqual(['cat-b', 'cat-c']);
	});

	test('returns empty when the top two are within the margin', () => {
		const ranked = rankExemplarMatches(
			[
				{ categoryId: 'cat-a', distance: 0.3 }, // sim 0.70
				{ categoryId: 'cat-b', distance: 0.33 } // sim 0.67
			],
			{ topN: 1, minSimilarity: 0.5, margin: 0.05 }
		);

		expect(ranked).toEqual([]);
	});

	test('assigns the winner when it beats the runner-up by the margin', () => {
		const ranked = rankExemplarMatches(
			[
				{ categoryId: 'cat-a', distance: 0.2 }, // sim 0.80
				{ categoryId: 'cat-b', distance: 0.4 } // sim 0.60
			],
			{ topN: 1, minSimilarity: 0.5, margin: 0.05 }
		);

		expect(ranked).toEqual(['cat-a']);
	});

	test('a single surviving category is never treated as ambiguous', () => {
		const ranked = rankExemplarMatches([{ categoryId: 'cat-a', distance: 0.2 }], {
			topN: 1,
			minSimilarity: 0.5,
			margin: 0.05
		});

		expect(ranked).toEqual(['cat-a']);
	});

	test('returns empty for no matches', () => {
		expect(rankExemplarMatches([], { topN: 3, minSimilarity: 0.5 })).toEqual([]);
	});
});
