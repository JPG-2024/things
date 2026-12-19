import { getTTSAuthHeaders } from '@/lib/utils/ttsAuth';
import {
	buildLibraBody,
	extractStringList,
	LIBRA_STYLES,
	type LibraSynthInput
} from '@/lib/utils/libraRequest';

/**
 * HTTP client of the Libra TTS service.
 *
 * Libra shares the port, the `X-API-Key` and the `/tts/mp3` route with
 * omnivoice (the two engines are never up at the same time), so it reuses
 * `VITE_TTS_API_URL`. The difference is the request body: fixed voices plus
 * style/pace/lang/seed/temperature/gap instead of reference-audio cloning.
 */

export * from '@/lib/utils/libraRequest';

const TTS_API_URL = import.meta.env.VITE_TTS_API_URL;

export interface LibraCatalog {
	voices: string[];
	styles: string[];
	languages: string[];
}

async function libraFetch(path: string, init: RequestInit = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	const auth = await getTTSAuthHeaders();
	for (const [name, value] of Object.entries(auth)) headers.set(name, value);
	return fetch(`${TTS_API_URL}${path}`, { ...init, headers });
}

async function parseErrorDetail(res: Response): Promise<string> {
	const err = await res.json().catch(() => ({}));
	const detail = (err as { detail?: unknown }).detail;
	return detail == null
		? `Error ${res.status}`
		: typeof detail === 'string'
			? detail
			: JSON.stringify(detail);
}

/**
 * Fetches one catalog endpoint. The engine answers every list wrapped in an
 * object keyed by the list name (`{"voices": [...]}`), so the caller passes the
 * key instead of assuming a bare array.
 */
async function fetchStringList(path: string, key: string): Promise<string[]> {
	const res = await libraFetch(path);
	if (!res.ok) throw new Error(await parseErrorDetail(res));
	return extractStringList(await res.json(), key);
}

/**
 * Loads the engine's voice/style/language lists. Styles fall back to the
 * documented constant when the endpoint returns an empty list, so the
 * dropdown is never blank.
 */
export async function fetchLibraCatalog(): Promise<LibraCatalog> {
	const [voices, styles, languages] = await Promise.all([
		fetchStringList('/voices', 'voices'),
		fetchStringList('/styles', 'styles'),
		fetchStringList('/languages', 'languages')
	]);
	return {
		voices,
		styles: styles.length > 0 ? styles : [...LIBRA_STYLES],
		languages
	};
}

/**
 * Synthesizes one chunk through `/tts/mp3` and returns the same shape as the
 * omnivoice and phonon paths: a playable MP3 blob plus its duration.
 */
export async function synthLibra(
	input: LibraSynthInput
): Promise<{ blob: Blob; durationSeconds: number | null }> {
	const res = await libraFetch('/tts/mp3', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(buildLibraBody(input)),
		signal: input.signal
	});

	if (res.status === 401) {
		throw new Error('TTS authentication failed. Please configure your API key in Settings.');
	}
	if (res.status === 429) {
		throw new Error('TTS rate limit exceeded. Please wait before trying again.');
	}
	if (!res.ok) {
		throw new Error(await parseErrorDetail(res));
	}

	const durationSeconds = Number.parseFloat(res.headers.get('X-Duration-Seconds') ?? 'null');
	const blob = await res.blob();
	if (blob.size === 0) {
		throw new Error('Generated audio is empty (0 bytes)');
	}
	return { blob, durationSeconds };
}
