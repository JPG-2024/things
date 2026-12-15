import { describe, expect, test } from 'bun:test';
import { buildTranscriptWithChapters, hasChapterText, sliceChapterText } from './chapterText';
import type { YouTubeCaption, YouTubeChapter } from '@/types/youtube.types';

const captions: YouTubeCaption[] = [
	{ caption: 'Hello', start_time: 0, end_time: 2 },
	{ caption: 'world', start_time: 2, end_time: 4 },
	{ caption: 'Second', start_time: 10, end_time: 12 },
	{ caption: 'part', start_time: 12, end_time: 14 }
];

const chapters: YouTubeChapter[] = [
	{ title: 'Intro', start_time: 0, end_time: 10 },
	{ title: 'Body', start_time: 10, end_time: null }
];

describe('buildTranscriptWithChapters', () => {
	test('builds the body and annotates chapter offsets that slice back to their captions', () => {
		const built = buildTranscriptWithChapters(captions, chapters);

		expect(built.text).toBe('Hello world Second part');
		expect(built.chapters).toHaveLength(2);
		expect(sliceChapterText(built.text, built.chapters[0])).toBe('Hello world');
		expect(sliceChapterText(built.text, built.chapters[1])).toBe('Second part');
		expect(hasChapterText(built.chapters[0])).toBe(true);
	});

	test('accounts for leading and trailing whitespace removed by trim', () => {
		const built = buildTranscriptWithChapters(
			[
				{ caption: '  First  ', start_time: 0, end_time: 5 },
				{ caption: 'Second', start_time: 5, end_time: 10 }
			],
			[
				{ title: 'One', start_time: 0, end_time: 5 },
				{ title: 'Two', start_time: 5, end_time: null }
			]
		);

		expect(sliceChapterText(built.text, built.chapters[0])).toBe('First');
		expect(sliceChapterText(built.text, built.chapters[1])).toBe('Second');
	});

	test('leaves chapters without captions in their range without offsets', () => {
		const built = buildTranscriptWithChapters(
			[{ caption: 'Only one', start_time: 0, end_time: 1 }],
			[
				{ title: 'Empty', start_time: 10, end_time: 20 },
				{ title: 'Played', start_time: 0, end_time: 5 }
			]
		);

		expect(hasChapterText(built.chapters[0])).toBe(false);
		expect(sliceChapterText(built.text, built.chapters[0])).toBeNull();
		expect(sliceChapterText(built.text, built.chapters[1])).toBe('Only one');
	});

	test('empty captions yield an empty body and preserve chapters without offsets', () => {
		const built = buildTranscriptWithChapters([], chapters);

		expect(built.text).toBe('');
		expect(built.chapters).toHaveLength(2);
		expect(hasChapterText(built.chapters[0])).toBe(false);
	});
});

describe('sliceChapterText', () => {
	test('clamps offsets outside the body and rejects missing ranges', () => {
		expect(
			sliceChapterText('short', {
				title: 'Out',
				start_time: 0,
				end_time: null,
				start_offset: -5,
				end_offset: 99
			})
		).toBe('short');
		expect(
			sliceChapterText('short', { title: 'Missing', start_time: 0, end_time: null })
		).toBeNull();
		expect(
			sliceChapterText('short', {
				title: 'Inverted',
				start_time: 0,
				end_time: null,
				start_offset: 4,
				end_offset: 2
			})
		).toBeNull();
	});
});
