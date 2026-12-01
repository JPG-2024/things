/**
 * Pure request-shape logic of the Libra TTS engine, kept free of HTTP/Tauri
 * imports so it stays unit-testable (see `libraRequest.test.ts`).
 */

/** Fixed style vocabulary accepted by the engine (400 for anything else). */
export const LIBRA_STYLES = [
	'warm',
	'cheerful',
	'excited',
	'sad',
	'frightened',
	'calm',
	'serious',
	'wry',
	'tender',
	'whispering',
	'dramatic',
	'documentary'
] as const;

export type LibraStyle = (typeof LIBRA_STYLES)[number];
/** Libra only knows two pace levels; `''` leaves the engine default. */
export type LibraPace = '' | 'slow' | 'fast';

export interface LibraSynthInput {
	text: string;
	voice: string;
	/** Empty = no style. */
	style?: string;
	/** Empty = engine default pace. */
	pace?: LibraPace;
	lang: string;
	/** 0 = no fixed seed (variation between runs). */
	seed?: number;
	temperature?: number;
	/** Pause in seconds inserted between sentences by the engine (0–5). */
	gap?: number;
	signal?: AbortSignal;
}

/**
 * Extracts a string list from a Libra catalog payload.
 *
 * The engine wraps every list in an object (`{"voices": [...]}`; same shape for
 * styles and languages), so a plain-array payload is only tolerated for
 * robustness. Unknown shapes (e.g. omnivoice's `{"profiles": [...]}`) yield an
 * empty list instead of throwing.
 */
export function extractStringList(payload: unknown, key: string): string[] {
	const value = Array.isArray(payload)
		? payload
		: typeof payload === 'object' && payload !== null
			? (payload as Record<string, unknown>)[key]
			: undefined;
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is string => typeof entry === 'string');
}

/** Request body sent to `/tts/mp3`; optional fields are omitted when unset. */
export function buildLibraBody(input: LibraSynthInput): Record<string, unknown> {
	const body: Record<string, unknown> = {
		text: input.text,
		voice: input.voice,
		lang: input.lang
	};
	if (input.style) body.style = input.style;
	if (input.pace) body.pace = input.pace;
	if (input.seed !== undefined && input.seed > 0) body.seed = input.seed;
	if (input.temperature !== undefined) body.temperature = input.temperature;
	if (input.gap !== undefined) body.gap = input.gap;
	return body;
}
