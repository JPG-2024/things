export interface ReasoningSegment {
	id: string;
	label?: string;
	text: string;
	streaming: boolean;
	/** Generated once the trace closes; the panel uses it instead of `label`. */
	title?: string;
}

/** Object the collector mutates; a reactive reasoning message in production. */
export interface ReasoningSegmentsHost {
	segments?: ReasoningSegment[];
}

/**
 * Groups reasoning tokens of one turn into labeled segments so each trace
 * (agent iteration, article brief, window partial, conclusion) renders as its
 * own panel, in arrival order. Labels key concurrent streams (briefs run while
 * the agent loop iterates); sequential streams pass the same label to reuse
 * their open segment.
 */
export class ReasoningSegmentCollector {
	private host: ReasoningSegmentsHost;
	private makeId: () => string;

	constructor(host: ReasoningSegmentsHost, makeId: () => string) {
		if (!host.segments) host.segments = [];
		this.host = host;
		this.makeId = makeId;
	}

	/** Returns the open segment for a label, creating one when none is. */
	open(label?: string): ReasoningSegment {
		const segments = this.host.segments ?? (this.host.segments = []);
		const existing = segments.find(
			(segment) => segment.streaming && (segment.label ?? undefined) === (label ?? undefined)
		);
		if (existing) return existing;
		const segment: ReasoningSegment = {
			id: this.makeId(),
			...(label ? { label } : {}),
			text: '',
			streaming: true
		};
		segments.push(segment);
		return segment;
	}

	append(segment: ReasoningSegment, token: string): void {
		if (!token) return;
		segment.text += token;
	}

	close(segment: ReasoningSegment): void {
		segment.streaming = false;
	}

	setTitle(segment: ReasoningSegment, title: string): void {
		segment.title = title;
	}

	closeAll(): void {
		for (const segment of this.host.segments ?? []) segment.streaming = false;
	}

	hasContent(): boolean {
		return (this.host.segments ?? []).some((segment) => segment.text.length > 0);
	}
}
