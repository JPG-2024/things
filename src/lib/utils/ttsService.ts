import { getTTSAuthHeaders } from '@/lib/utils/ttsAuth';
import { synthPhonon } from '@/lib/utils/phononService';
import { synthLibra } from '@/lib/utils/libraService';

const TTS_API_URL = import.meta.env.VITE_TTS_API_URL;
const WHISPER_API_URL = import.meta.env.VITE_WHISPER_API_URL;
const TRANSCRIBE_API_URL = import.meta.env.VITE_TRANSCRIBE_API_URL ?? 'http://localhost:8001';

export interface VoiceProfile {
	id: string;
	name_prefix: string;
	language?: string;
	image_src?: string;
}

export interface Voice {
	name: string;
	profile_id: string;
	audio_file: string;
	text_reference: string;
	file_id?: string;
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

async function setErrorFrom(err: unknown, fallback: string): Promise<void> {
	const { ttsState } = await import('@/stores/ttsStore.svelte');
	ttsState.errorMessage = err instanceof Error ? err.message : fallback;
}

function isAbort(err: unknown): boolean {
	return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Fetch against the TTS API with the stored `X-API-Key` attached. Every
 * endpoint except `/health`, `/internal/*`, `/images/*` and `/outputs/*`
 * requires it, so all TTS calls must go through here rather than calling
 * `fetch` directly.
 */
async function ttsFetch(path: string, init: RequestInit = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	const auth = await getTTSAuthHeaders();
	for (const [name, value] of Object.entries(auth)) headers.set(name, value);
	return fetch(`${TTS_API_URL}${path}`, { ...init, headers });
}

/** Shared promise for the voice profile list; see {@link fetchVoiceProfiles}. */
let voiceProfilesPromise: Promise<VoiceProfile[]> | null = null;

async function requestVoiceProfiles(silent: boolean): Promise<VoiceProfile[]> {
	try {
		const res = await ttsFetch('/voices');
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			if (!silent) await setErrorFrom(new Error(message), 'Failed to fetch voice profiles');
			throw new Error(message);
		}
		const data: { profiles: VoiceProfile[] } = await res.json();

		return data.profiles.reverse();
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		if (!silent) await setErrorFrom(err, 'Failed to fetch voice profiles');
		throw err;
	}
}

/**
 * Shared fetch of the voice profile list. Callers without `force` reuse the
 * in-flight (or last resolved) fetch, so the boot's concurrent loaders and the
 * podcast tab share one request. Mutation sites (create/edit profile) pass
 * `force` so the next caller sees fresh data. A rejected fetch is not sticky:
 * the next call retries. Returns a defensive copy so no holder can mutate the
 * shared list (e.g. the in-place `reverse`).
 */
export async function fetchVoiceProfiles(
	opts: { silent?: boolean; force?: boolean } = {}
): Promise<VoiceProfile[]> {
	const { silent = false, force = false } = opts;
	if (force) voiceProfilesPromise = null;
	voiceProfilesPromise ??= requestVoiceProfiles(silent);
	const promise = voiceProfilesPromise;
	void promise.catch(() => {
		if (voiceProfilesPromise === promise) voiceProfilesPromise = null;
	});
	return promise.then((profiles) => [...profiles]);
}

export function getImage(filename: string): string {
	return `${TTS_API_URL}${filename}`;
}

export async function fetchVoiceChunks(profileId: string, silent = false): Promise<Voice[]> {
	try {
		const res = await ttsFetch(`/voices/${encodeURIComponent(profileId)}`);
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			if (!silent) await setErrorFrom(new Error(message), 'Failed to fetch voice chunks');
			throw new Error(message);
		}
		const data: { chunks: Voice[] } = await res.json();
		return data.chunks;
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		if (!silent) await setErrorFrom(err, 'Failed to fetch voice chunks');
		throw err;
	}
}

export async function deleteVoiceChunk(name: string): Promise<void> {
	try {
		const res = await ttsFetch(`/voices/chunk/${encodeURIComponent(name)}`, {
			method: 'DELETE'
		});
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			await setErrorFrom(new Error(message), 'Failed to delete voice chunk');
			throw new Error(message);
		}
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		await setErrorFrom(err, 'Failed to delete voice chunk');
		throw err;
	}
}

export async function deleteVoiceProfile(profileId: string): Promise<void> {
	try {
		const res = await ttsFetch(`/voices/${encodeURIComponent(profileId)}`, {
			method: 'DELETE'
		});
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			await setErrorFrom(new Error(message), 'Failed to delete voice profile');
			throw new Error(message);
		}
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		await setErrorFrom(err, 'Failed to delete voice profile');
		throw err;
	}
}

export async function updateVoiceProfile(
	profileId: string,
	patch: { name_prefix?: string; image_src?: string }
): Promise<VoiceProfile> {
	try {
		const res = await ttsFetch(`/voices/${encodeURIComponent(profileId)}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(patch)
		});
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			await setErrorFrom(new Error(message), 'Failed to update voice profile');
			throw new Error(message);
		}
		return (await res.json()) as VoiceProfile;
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		await setErrorFrom(err, 'Failed to update voice profile');
		throw err;
	}
}

export async function* parseSSE(
	response: Response
): AsyncGenerator<{ event: string | null; data: unknown }> {
	if (!response.body) throw new Error('Response body is null');
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	let currentEvent: string | null = null;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const parts = buffer.split('\n');
		buffer = parts.pop() ?? '';
		for (const part of parts) {
			if (part.startsWith('event: ')) currentEvent = part.slice(7);
			else if (part.startsWith('data: ')) {
				yield { event: currentEvent, data: JSON.parse(part.slice(6)) };
			}
		}
	}
}

export async function addVoice(
	params: {
		url: string;
		segment?: string;
		name_prefix?: string;
		chunk_count?: number;
		image_src?: string;
	},
	signal?: AbortSignal
): Promise<Response> {
	const body: Record<string, unknown> = {
		url: params.url,
		segment: params.segment ?? '*00:00-01:00',
		name_prefix: params.name_prefix ?? 'chunk',
		chunk_count: params.chunk_count ?? 5
	};
	if (params.image_src) {
		body.image_src = params.image_src;
	}

	try {
		const res = await fetch(`${WHISPER_API_URL}/transcribe-chunks`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
			signal
		});
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			await setErrorFrom(new Error(message), 'Failed to start transcription');
			throw new Error(message);
		}
		return res;
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		await setErrorFrom(err, 'Failed to start transcription');
		throw err;
	}
}

export interface UploadVoiceResult {
	profile_id: string;
	name_prefix: string;
	language: string;
	created_profile: boolean;
	chunks: Voice[];
}

/**
 * Uploads a recorded WAV blob to the whisper service, which transcribes it and
 * creates a chunk. A new profile is created when `namePrefix` does not exist yet,
 * otherwise the chunk is appended to the existing profile.
 */
export async function uploadVoiceFromAudio(
	blob: Blob,
	params: { namePrefix: string; imageSrc?: string }
): Promise<UploadVoiceResult> {
	const query = new URLSearchParams({ name_prefix: params.namePrefix });
	if (params.imageSrc) query.set('image_src', params.imageSrc);

	try {
		const res = await fetch(`${WHISPER_API_URL}/voices/upload?${query.toString()}`, {
			method: 'POST',
			headers: { 'Content-Type': 'audio/wav' },
			body: blob
		});
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			await setErrorFrom(new Error(message), 'Failed to save recorded voice');
			throw new Error(message);
		}
		return (await res.json()) as UploadVoiceResult;
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		await setErrorFrom(err, 'Failed to save recorded voice');
		throw err;
	}
}

export interface SpeechConfigInput {
	/**
	 * Voice-design instruct string (restricted backend vocabulary, e.g.
	 * "female, middle-aged, low pitch"). Non-empty switches synthesis from
	 * voice cloning to instruct generation, which uses no reference audio.
	 */
	instruct?: string;
	numStep: number;
	denoise: boolean;
	guidanceScale: number;
	speed: number;
	preprocessPrompt: boolean;
	postprocessOutput: boolean;
	tShift?: number;
	positionTemperature?: number;
	classTemperature?: number;
	layerPenaltyFactor?: number;
	duration?: number;
	audioChunkDuration?: number;
	audioChunkThreshold?: number;
}

export function sanitizeForTTS(text: string): string {
	return (
		text
			// strip markdown links/images: [label](url) -> label, ![alt](url) -> alt
			.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
			// strip inline code fences and emphasis/heading markers
			.replace(/[*_`~>#]/g, '')
			// strip remaining markdown punctuation
			.replace(/[[\]()|]/g, ' ')
			// strip emoji and other symbol/punctuation unicode ranges
			.replace(
				/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{2300}-\u{23FF}\u{2000}-\u{206F}\u{2E00}-\u{2E7F}\u{FE00}-\u{FE0F}\u{2100}-\u{214F}\u{2460}-\u{24FF}]/gu,
				''
			)
			// collapse repeated whitespace
			.replace(/\s+/g, ' ')
			.trim()
	);
}

export function buildSpeechParams(
	config: SpeechConfigInput,
	text: string,
	refAudio: string,
	refText: string
): Parameters<typeof generateSpeech>[0] {
	// Voice-design path: the instruct route (/v1/audio/speech with
	// instructions) is not the cloning diffusion sampler, so cloning-only
	// synthesis parameters are meaningless there and are omitted.
	if (config.instruct) {
		return {
			text,
			instruct: config.instruct,
			speed: config.speed
		};
	}
	return {
		text,
		ref_audio: refAudio,
		ref_text: refText,
		num_step: config.numStep,
		denoise: config.denoise,
		guidance_scale: config.guidanceScale,
		t_shift: config.tShift,
		position_temperature: config.positionTemperature,
		class_temperature: config.classTemperature,
		layer_penalty_factor: config.layerPenaltyFactor,
		duration: config.duration,
		speed: config.speed,
		preprocess_prompt: config.preprocessPrompt,
		postprocess_output: config.postprocessOutput,
		audio_chunk_duration: config.audioChunkDuration,
		audio_chunk_threshold: config.audioChunkThreshold
	};
}

export async function generateSpeech(
	params: {
		text: string;
		instruct?: string;
		/** Reference audio for voice cloning; omit when `instruct` is provided. */
		ref_audio?: string;
		ref_text?: string;
		/** Diffusion-sampler settings; only meaningful for the cloning path. */
		num_step?: number;
		denoise?: boolean;
		guidance_scale?: number;
		t_shift?: number;
		position_temperature?: number;
		class_temperature?: number;
		layer_penalty_factor?: number;
		duration?: number;
		speed: number;
		preprocess_prompt?: boolean;
		postprocess_output?: boolean;
		audio_chunk_duration?: number;
		audio_chunk_threshold?: number;
	},
	signal?: AbortSignal
): Promise<{ blob: Blob; durationSeconds: number | null }> {
	// Engine switch (one branch for every caller: ttsStore, ConversationMode,
	// the design-voice test). Dynamic import mirrors setErrorFrom: ttsStore
	// imports this module, so a static import would close the cycle.
	const { ttsState } = await import('@/stores/ttsStore.svelte');
	if (ttsState.config.engine === 'phonon') {
		return synthPhonon({
			text: params.text,
			voice: ttsState.config.phononVoice,
			temperature: ttsState.config.phononTemperature,
			signal
		});
	}

	try {
		if (ttsState.config.engine === 'libra') {
			const { config } = ttsState;
			return await synthLibra({
				text: params.text,
				voice: config.libraVoice,
				style: config.libraStyle,
				pace: config.libraPace,
				lang: config.libraLang,
				seed: config.libraSeed,
				temperature: config.libraTemperature,
				gap: config.libraGap,
				signal
			});
		}

		const res = await ttsFetch('/tts/mp3', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(params),
			signal
		});

		if (res.status === 401) {
			throw new Error('TTS authentication failed. Please configure your API key in Settings.');
		}
		if (res.status === 429) {
			throw new Error('TTS rate limit exceeded. Please wait before trying again.');
		}
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			await setErrorFrom(new Error(message), 'Failed to generate speech');
			throw new Error(message);
		}
		const durationSeconds = Number.parseFloat(res.headers.get('X-Duration-Seconds') ?? 'null');

		const blob = await res.blob();

		return { blob, durationSeconds };
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		await setErrorFrom(err, 'Failed to generate speech');
		throw err;
	}
}

export interface TranscribeLinkResult {
	text: string;
	language: string;
}

export async function transcribeLink(
	url: string,
	signal?: AbortSignal
): Promise<TranscribeLinkResult> {
	try {
		const res = await fetch(`${TRANSCRIBE_API_URL}/transcribe-link`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ url }),
			signal
		});
		if (!res.ok) {
			const message = await parseErrorDetail(res);
			await setErrorFrom(new Error(message), 'Failed to transcribe link');
			throw new Error(message);
		}
		return (await res.json()) as TranscribeLinkResult;
	} catch (err) {
		if (isAbort(err)) throw err;
		if (err instanceof Error && err.message) throw err;
		await setErrorFrom(err, 'Failed to transcribe link');
		throw err;
	}
}
