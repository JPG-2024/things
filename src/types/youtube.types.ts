/**
 * Context of the floating YouTube player.
 *
 * It lives in its own module because both the player component and the
 * store need it, and neither of them should depend on the other.
 */
export type YouTubePlayerContext = {
	mediaDirectory: string;
	thumbnailImage: string;
	thumbnailImageSrc: string;
	videoId: string;
	url: string;
	/** Start offset requested when the player opens this video (chapter click). */
	startTime?: number;
};

/** One timed caption of `get_youtube_transcript_timed`. */
export interface YouTubeCaption {
	caption: string;
	start_time: number;
	end_time: number;
}

/** One chapter marker of a video, in seconds. */
export interface YouTubeChapter {
	title: string;
	start_time: number;
	end_time: number | null;
	/** Character range of the chapter inside the stored raw transcript. */
	start_offset?: number;
	end_offset?: number;
}

/** Payload of `get_youtube_transcript_timed`. */
export interface YouTubeTranscriptPayload {
	captions: YouTubeCaption[];
	chapters: YouTubeChapter[];
}
