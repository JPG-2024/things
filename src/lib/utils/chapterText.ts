import type { YouTubeCaption, YouTubeChapter } from '@/types/youtube.types';

export interface TranscriptWithChapters {
	text: string;
	chapters: YouTubeChapter[];
}

interface PositionedCaption {
	start: number;
	end: number;
	start_time: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/**
 * Joins the timed captions into the transcript body and annotates every
 * chapter with the character range it covers in that exact body.
 */
export function buildTranscriptWithChapters(
	captions: YouTubeCaption[],
	chapters: YouTubeChapter[]
): TranscriptWithChapters {
	const pieces = captions.map((caption) => caption.caption ?? '');
	const raw = pieces.join(' ');
	const text = raw.trim();
	const baseChapters = chapters.map(({ title, start_time, end_time }) => ({
		title,
		start_time,
		end_time
	}));

	if (!text) {
		return { text, chapters: baseChapters };
	}

	const leading = raw.length - raw.trimStart().length;
	let cursor = 0;
	const positioned: PositionedCaption[] = [];
	pieces.forEach((piece, index) => {
		const start = cursor;
		const end = start + piece.length;
		cursor = end + (index < pieces.length - 1 ? 1 : 0);
		const adjustedStart = clamp(start - leading, 0, text.length);
		const adjustedEnd = clamp(end - leading, 0, text.length);
		if (adjustedEnd > adjustedStart) {
			positioned.push({
				start: adjustedStart,
				end: adjustedEnd,
				start_time: captions[index]?.start_time ?? 0
			});
		}
	});

	return {
		text,
		chapters: baseChapters.map((chapter) => {
			const endTime = chapter.end_time;
			const included = positioned.filter(
				(caption) =>
					caption.start_time >= chapter.start_time &&
					(endTime === null || endTime === undefined || caption.start_time < endTime)
			);
			if (included.length === 0) return chapter;

			const startOffset = included[0].start;
			const endOffset = Math.max(startOffset, included[included.length - 1].end);
			if (endOffset <= startOffset) return chapter;

			return {
				...chapter,
				start_offset: startOffset,
				end_offset: endOffset
			};
		})
	};
}

export function hasChapterText(chapter: YouTubeChapter): boolean {
	return (
		typeof chapter.start_offset === 'number' &&
		typeof chapter.end_offset === 'number' &&
		Number.isFinite(chapter.start_offset) &&
		Number.isFinite(chapter.end_offset) &&
		chapter.end_offset > chapter.start_offset
	);
}

/** Reads one chapter's text from the stored transcript body. */
export function sliceChapterText(body: string, chapter: YouTubeChapter): string | null {
	if (!hasChapterText(chapter)) return null;

	const start = clamp(Math.trunc(chapter.start_offset as number), 0, body.length);
	const end = clamp(Math.trunc(chapter.end_offset as number), start, body.length);
	const sliced = body.slice(start, end).trim();
	return sliced || null;
}
