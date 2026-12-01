import { viewState } from './viewStore.svelte';
import {
	addVoice,
	generateSpeech,
	buildSpeechParams,
	sanitizeForTTS,
	parseSSE,
	fetchVoiceProfiles,
	fetchVoiceChunks,
	type Voice,
	type VoiceProfile
} from '@/lib/utils/ttsService';
import {
	phononAvailable as probePhononAvailable,
	listPhononVoices,
	unloadPhonon
} from '@/lib/utils/phononService';
import { fetchLibraCatalog, LIBRA_STYLES, type LibraPace } from '@/lib/utils/libraService';
import { splitTextIntoChunksMeta } from '@/lib/utils/splitText';
import { translateText } from '@/lib/utils/inference/translation';
import { errorStore } from '@/stores/errorStore.svelte';
import { loadingStore } from '@/stores/loadingStore.svelte';
import type { WheelSelection } from '@/types/tts.types';

export interface TTSRefConfig {
	refAudioFilename: string;
	refText: string;
}

/**
 * A content block currently on screen that can be spoken (e.g. a mounted
 * `MarkdownRenderer`). The text is read through a getter at press time, not
 * captured at registration, so streamed content stays current.
 */
export interface TTSTextTarget {
	id: string;
	getText: () => string;
}

export interface TTSConfig extends TTSRefConfig {
	/**
	 * Synthesis engine: the external omnivoice HTTP service (default), the
	 * on-device Phonon checkpoint behind Tauri (`phonon_tts.rs`) or the Libra
	 * HTTP service (fixed voices, same port/key as omnivoice). Part of
	 * `configSig`, so flipping it rebuilds the whole playlist — generated
	 * blobs are from the other engine and must not mix.
	 */
	engine: 'omnivoice' | 'phonon' | 'libra';
	/** Registered Phonon voice name; '' = the checkpoint's default voice. */
	phononVoice: string;
	/** Phonon flow temperature (0–1). */
	phononTemperature: number;
	/** Libra fixed voice name (`nina`, `sofia`, …); validated against /voices. */
	libraVoice: string;
	/** Libra style ('' = engine default); one of `LIBRA_STYLES`. */
	libraStyle: string;
	/** Libra pace ('' = engine default); Libra only knows slow/fast. */
	libraPace: LibraPace;
	/** Libra language code or `auto`; defaults to the app language. */
	libraLang: string;
	/** Libra seed; 0 = no fixed seed (variation between runs). */
	libraSeed: number;
	/** Libra generation temperature (0, 2]. */
	libraTemperature: number;
	/** Libra pause between sentences inserted by the engine (0–5 s). */
	libraGap: number;
	/**
	 * Voice-design instruct (restricted backend vocabulary). '' = voice
	 * cloning through reference audio. Changing it is part of `configSig`,
	 * so it rebuilds the whole playlist.
	 */
	instruct?: string;
	numStep: number;
	denoise: boolean;
	guidanceScale: number;
	speed: number;
	preprocessPrompt: boolean;
	postprocessOutput: boolean;
	randomChunk: boolean;
	splitLevel: 0 | 1 | 2 | 3;
	tShift?: number;
	positionTemperature?: number;
	classTemperature?: number;
	layerPenaltyFactor?: number;
	duration?: number;
	audioChunkDuration?: number;
	audioChunkThreshold?: number;
}

class TTSState {
	isLoading = $state(false);
	isPlaying = $state(false);
	isPaused = $state(false);
	errorMessage = $state('');
	durationSeconds = $state<number | null>(null);

	/* ------------------------------------------------------------------ */
	/* On-screen text targets (blocks under the pointer, e.g. MarkdownRenderer) */
	/* ------------------------------------------------------------------ */

	/**
	 * Every registered text block. Components register themselves in `onMount`
	 * and unregister on teardown, so this list tracks what is actually mounted.
	 */
	targets = $state<TTSTextTarget[]>([]);
	/** Id of the block currently under the pointer (see `ttsTargetTracker`). */
	hoveredTargetId = $state<string | null>(null);
	private _nextTargetId = 0;

	hoveredTarget = $derived(
		this.targets.find((target) => target.id === this.hoveredTargetId) ?? null
	);

	textContents = $state<string[]>([]);
	isGenerating = $state(false);
	blobs = $state<Blob[]>([]);
	generatedId = $state('');
	chunksGenerated = $state(0);
	totalChunks = $state(0);
	lastVoiceChunkIndex = $state<number | null>(null);
	private _generationAbort: AbortController | null = null;
	private _nextChunkPromise: Promise<boolean> | null = null;
	private _allChunks: string[] = [];
	private _nextChunkIndex = 0;
	private _generationSession = 0;
	private _generationTimes: number[] = [];
	private _chunkVoiceIndices = $state<number[]>([]);
	private readonly _MAX_TRACKED_TIMES = 5;
	/**
	 * Conservative fallback used before any chunk has been measured, so the
	 * first prefetch already gets a real margin on slow backends instead of
	 * only `MIN_PREBUFFER`.
	 */
	private readonly _DEFAULT_GENERATION_TIME = 8;

	language = $derived(viewState.language);
	config = $state<TTSConfig>({
		refAudioFilename: '042dee8a-d68d-4419-941b-eff42003d10e_0.mp3',
		refText:
			' Tenemos una novedad de un laboratorio de inteligencia artificial japonés llamado Sakana,  que acaba de lanzar algo conocido como Sakan…',
		engine: 'omnivoice',
		phononVoice: '',
		phononTemperature: 0.3,
		libraVoice: 'nina',
		libraStyle: '',
		libraPace: '',
		libraLang: 'es',
		libraSeed: 0,
		libraTemperature: 1.0,
		libraGap: 0.3,
		instruct: '',
		numStep: 16,
		denoise: true,
		guidanceScale: 2.0,
		speed: 1.0,
		preprocessPrompt: true,
		postprocessOutput: true,
		randomChunk: true,
		splitLevel: 1
	});
	/**
	 * Synthesis-parameter signature used to decide when the whole playlist must
	 * be regenerated. The voice reference (`refAudioFilename`/`refText`) is
	 * intentionally excluded: references are applied per-chunk through the
	 * pending-refs mechanism, so switching voice/profile must not rebuild from
	 * the first chunk.
	 */
	configSig = $derived(
		JSON.stringify({
			engine: this.config.engine,
			phononVoice: this.config.phononVoice,
			phononTemperature: this.config.phononTemperature,
			libraVoice: this.config.libraVoice,
			libraStyle: this.config.libraStyle,
			libraPace: this.config.libraPace,
			libraLang: this.config.libraLang,
			libraSeed: this.config.libraSeed,
			libraTemperature: this.config.libraTemperature,
			libraGap: this.config.libraGap,
			instruct: this.config.instruct,
			numStep: this.config.numStep,
			denoise: this.config.denoise,
			guidanceScale: this.config.guidanceScale,
			speed: this.config.speed,
			preprocessPrompt: this.config.preprocessPrompt,
			postprocessOutput: this.config.postprocessOutput,
			randomChunk: this.config.randomChunk,
			splitLevel: this.config.splitLevel,
			tShift: this.config.tShift,
			positionTemperature: this.config.positionTemperature,
			classTemperature: this.config.classTemperature,
			layerPenaltyFactor: this.config.layerPenaltyFactor,
			duration: this.config.duration,
			audioChunkDuration: this.config.audioChunkDuration,
			audioChunkThreshold: this.config.audioChunkThreshold
		})
	);
	private generatedConfigSig = $state('');

	pauseSettings = $state({ minGapMs: 0.4, maxGapMs: 1, betweenParagraphs: 1.5 });
	/** Ducking volume for the floating YouTube player while TTS is playing (0–30). */
	volumeWhileTTS = $state(2);
	/** Auto-minimize the floating YouTube player while TTS is playing. */
	autoMinimizeWhileTTS = $state(true);
	/**
	 * Seconds into the current chunk's playback before the next chunk's
	 * generation is requested. Spreads requests out so the backend isn't hit
	 * back-to-back (rate limits). The underrun path still requests
	 * immediately, so a chunk shorter than this never stalls.
	 */
	prefetchDelaySeconds = $state(4);
	/** Duration (ms) of the YouTube-player volume fade when ducking/restoring. 0 = instant. */
	volumeFadeMs = $state(400);
	private _chunkEndsParagraph: boolean[] = [];

	get averageGenerationTime(): number {
		if (this._generationTimes.length === 0) return this._DEFAULT_GENERATION_TIME;
		return this._generationTimes.reduce((a, b) => a + b, 0) / this._generationTimes.length;
	}

	/**
	 * Tracks how long a chunk took to synthesize and logs it next to the audio
	 * duration it produced. When generation is consistently slower than the
	 * audio it yields, the pipeline has a structural deficit: no prefetch lead
	 * can hide the gap, and the fix belongs in chunking/`numStep` instead.
	 */
	private _recordGenerationTime(genSeconds: number, audioSeconds: number | null): void {
		this._generationTimes.push(genSeconds);
		if (this._generationTimes.length > this._MAX_TRACKED_TIMES) {
			this._generationTimes.shift();
		}

		const audio =
			audioSeconds === null || Number.isNaN(audioSeconds) || audioSeconds <= 0
				? null
				: audioSeconds;
		const ratio = audio === null ? null : genSeconds / audio;
		console.debug(
			`[TTS] chunk generated in ${genSeconds.toFixed(2)}s` +
				(audio === null ? '' : ` for ${audio.toFixed(2)}s of audio`) +
				(ratio === null ? '' : ` (ratio ${ratio.toFixed(2)})`)
		);
	}

	get chunkEndsParagraph(): readonly boolean[] {
		return this._chunkEndsParagraph;
	}

	pauseAfter(index: number): number {
		if (index >= this.totalChunks - 1) return 0;
		if (this._chunkEndsParagraph[index]) return this.pauseSettings.betweenParagraphs;
		const { minGapMs, maxGapMs } = this.pauseSettings;
		const min = Math.min(minGapMs, maxGapMs);
		const max = Math.max(minGapMs, maxGapMs);
		return min + Math.random() * (max - min);
	}

	/**
	 * Voice-chunk index used to synthesize a playlist chunk: 0-based into
	 * `voiceChunks`, `-1` when the default/config reference was used, `null`
	 * when the playlist doesn't cover that index.
	 */
	voiceChunkIndexAt(playlistIndex: number): number | null {
		return this._chunkVoiceIndices[playlistIndex] ?? null;
	}

	sentenceGapMs(): number {
		const { minGapMs, maxGapMs } = this.pauseSettings;
		const min = Math.min(minGapMs, maxGapMs);
		const max = Math.max(minGapMs, maxGapMs);
		return (min + Math.random() * (max - min)) * 1000;
	}

	paragraphGapMs(): number {
		return this.pauseSettings.betweenParagraphs * 1000;
	}

	voiceChunks = $state<Voice[]>([]);
	private _chunkRefs: Array<{ refAudioFilename: string; refText: string }> = [];

	videoUrl = $state('');
	segment = $state('00:00-01:00');
	/** Single source of truth for the active TTS voice profile. */
	selectedProfileId = $state('');
	namePrefix = $state('@ia_innova');
	chunkCount = $state(1);
	imageSrc = $state('');
	addVoiceStatus = $state<'' | 'downloading' | 'transcribing' | 'chunking' | 'done' | 'error'>('');
	addVoiceMessage = $state('');
	addVoiceLoading = $state(false);
	private abortController: AbortController | null = null;

	/**
	 * Registers an on-screen text block as a TTS candidate and returns the id
	 * the pointer tracker matches against (`data-tts-target`).
	 */
	registerTarget(getText: () => string): string {
		const id = `t${++this._nextTargetId}`;
		this.targets = [...this.targets, { id, getText }];
		return id;
	}

	unregisterTarget(id: string): void {
		this.targets = this.targets.filter((target) => target.id !== id);
		if (this.hoveredTargetId === id) this.hoveredTargetId = null;
	}

	setHoveredTarget(id: string | null): void {
		if (this.hoveredTargetId === id) return;
		this.hoveredTargetId = id;
	}

	setTextContents(contents: string[]): void {
		this.textContents = contents;
	}

	addTextContent(content: string): void {
		this.textContents = [...this.textContents, content];
	}

	clearTextContents(): void {
		this.textContents = [];
	}

	setVoiceChunks(chunks: Voice[]): void {
		this.voiceChunks = chunks;
		if (chunks.length === 0) return;
		// Silently drop a persisted reference chunk that no longer exists.
		if (!chunks.some((c) => c.audio_file === this.config.refAudioFilename)) {
			this.config.refAudioFilename = chunks[0].audio_file;
			this.config.refText = chunks[0].text_reference;
		}
	}

	/** Authoritative voice-profile list (BOOT-2b: consolidated voice state). */
	voiceProfiles = $state<VoiceProfile[]>([]);

	/* ------------------------------------------------------------------ */
	/* Phonon (on-device engine)                                           */
	/* ------------------------------------------------------------------ */

	/**
	 * Whether this build compiled the `phonon` cargo feature. Probed once at
	 * boot; while `null` the engine switch renders optimistically enabled and
	 * corrects itself when the probe lands. A build without the feature never
	 * offers Phonon (the commands would error).
	 */
	phononAvailable = $state<boolean | null>(null);
	/** Registered voices of the local checkpoint; loaded lazily on first use. */
	phononVoices = $state<string[]>([]);
	phononVoicesLoading = $state(false);
	/** Model directory the voice list was loaded from (reload on change). */
	private _phononVoicesDir = '';

	/**
	 * Boot probe for the engine switch (Q24). Must never throw: outside Tauri
	 * (plain browser dev) there is no IPC and Phonon reports unavailable.
	 */
	async initPhonon(): Promise<void> {
		this.phononAvailable = await probePhononAvailable();
		if (!this.phononAvailable && this.config.engine === 'phonon') {
			// Persisted engine from a build without the feature: fall back so
			// playback isn't stuck on commands that always error.
			this.config.engine = 'omnivoice';
		}
		if (this.config.engine === 'libra') {
			// Boot with Libra persisted: the modal's dropdowns need the catalog
			// even if setEngine never ran this session.
			void this.loadLibraCatalog();
		}
	}

	/**
	 * Loads the checkpoint's voice names, paying the one-time model load.
	 * Cached per directory: switching the model dir in TTS settings invalidates it.
	 */
	async loadPhononVoices(force = false): Promise<void> {
		const dir = viewState.phononModelsDir.trim();
		// No checkpoint picked yet: nothing to list, and invoking with an empty
		// path would surface a spurious "not a directory" error.
		if (!dir) {
			this.clearPhononVoices();
			return;
		}
		if (!force && this._phononVoicesDir === dir && this.phononVoices.length > 0) return;
		this.phononVoicesLoading = true;
		try {
			const voices = await listPhononVoices();
			this.phononVoices = voices;
			this._phononVoicesDir = dir;
			// Silently drop a persisted voice the new checkpoint doesn't carry,
			// mirroring setVoiceChunks with a vanished reference chunk.
			if (this.config.phononVoice && !voices.includes(this.config.phononVoice)) {
				this.config.phononVoice = '';
			}
			this.errorMessage = '';
		} catch (err) {
			this.phononVoices = [];
			this._phononVoicesDir = '';
			this.errorMessage = err instanceof Error ? err.message : 'Failed to load Phonon voices';
		} finally {
			this.phononVoicesLoading = false;
		}
	}

	/** Drops the cached voice list when the checkpoint path is cleared. */
	clearPhononVoices(): void {
		this.phononVoices = [];
		this._phononVoicesDir = '';
		this.config.phononVoice = '';
	}

	/* ------------------------------------------------------------------ */
	/* Libra (HTTP engine, fixed voices)                                   */
	/* ------------------------------------------------------------------ */

	/** Fixed voices reported by `/voices`; loaded lazily on first use. */
	libraVoices = $state<string[]>([]);
	/** Styles reported by `/styles`, with the documented list as fallback. */
	libraStyles = $state<string[]>([...LIBRA_STYLES]);
	/** ISO codes reported by `/languages` (choices exclude `auto`). */
	libraLanguages = $state<string[]>([]);
	libraCatalogLoading = $state(false);
	/** Last catalog fetch error; the modal shows it as a hint. */
	libraCatalogError = $state('');

	/**
	 * Loads the engine's voice/style/language lists. Fetched on first use
	 * (switch to Libra or boot with Libra persisted) instead of at boot, since
	 * the service is not running while omnivoice is up.
	 */
	async loadLibraCatalog(force = false): Promise<void> {
		if (this.libraCatalogLoading) return;
		if (!force && this.libraVoices.length > 0 && this.libraLanguages.length > 0) return;
		this.libraCatalogLoading = true;
		this.libraCatalogError = '';
		try {
			const catalog = await fetchLibraCatalog();
			this.libraVoices = catalog.voices;
			this.libraStyles = catalog.styles;
			this.libraLanguages = catalog.languages;
			// Silently drop a persisted choice the engine no longer offers,
			// mirroring setVoiceChunks with a vanished reference chunk.
			if (catalog.voices.length > 0 && !catalog.voices.includes(this.config.libraVoice)) {
				this.config.libraVoice = catalog.voices[0];
			}
			if (this.config.libraStyle && !catalog.styles.includes(this.config.libraStyle)) {
				this.config.libraStyle = '';
			}
			if (
				this.config.libraLang !== 'auto' &&
				catalog.languages.length > 0 &&
				!catalog.languages.includes(this.config.libraLang)
			) {
				this.config.libraLang = 'auto';
			}
		} catch (err) {
			this.libraCatalogError = err instanceof Error ? err.message : 'Failed to load Libra voices';
		} finally {
			this.libraCatalogLoading = false;
		}
	}

	/**
	 * Flips the synthesis engine. On switch-off it drops the resident model
	 * (fire-and-forget: the next Phonon request lazy-loads again). The caller
	 * owns the playlist rebuild — `engine` is in `configSig`, so the existing
	 * regeneration effect handles it like any synth-param change.
	 */
	setEngine(engine: 'omnivoice' | 'phonon' | 'libra'): void {
		if (this.config.engine === engine) return;
		this.config.engine = engine;
		if (engine === 'phonon') {
			void this.loadPhononVoices();
		} else {
			void unloadPhonon();
		}
		if (engine === 'libra') {
			void this.loadLibraCatalog();
		}
	}

	/** Fetches the chunk list of a profile into `voiceChunks`/`config` refs. */
	async loadVoiceChunksForProfile(profileId: string, silent = false): Promise<void> {
		try {
			this.setVoiceChunks(await fetchVoiceChunks(profileId, silent));
		} catch (err) {
			if (silent) {
				console.warn('[TTS] Failed to load voice chunks', err);
				return;
			}
			this.errorMessage = err instanceof Error ? err.message : 'Failed to load voice chunks';
		}
	}

	/** Boot loader: silent fetch + activate the persisted/first profile. */
	async initVoiceProfiles(force = false): Promise<void> {
		try {
			this.voiceProfiles = await fetchVoiceProfiles({ silent: true, force });
			const resolvedId = this.resolveProfileId(this.voiceProfiles);
			const match = this.voiceProfiles.find((p) => p.id === resolvedId);
			if (match) {
				this.selectedProfileId = match.id;
				this.namePrefix = match.name_prefix;
				await this.loadVoiceChunksForProfile(match.id, true);
			}
		} catch (err) {
			console.warn('[TTS] Failed to load voices', err);
		}
	}

	/** Applies a wheel selection to the synthesis config and pending chunks. */
	async handleVoiceWheelChange(sel: WheelSelection): Promise<void> {
		const profile = this.voiceProfiles.find((p) => p.id === sel.profileId);
		if (profile) {
			this.selectedProfileId = profile.id;
			this.namePrefix = profile.name_prefix;
			await this.loadVoiceChunksForProfile(profile.id);
			const firstChunk = this.voiceChunks[0];
			if (firstChunk) {
				this.config.refAudioFilename = firstChunk.audio_file;
				this.config.refText = firstChunk.text_reference;
			}
		}

		this.config.randomChunk = sel.randomChunk;
		this.config.numStep = sel.synthParams.numStep;
		this.config.guidanceScale = sel.synthParams.guidanceScale;
		this.config.speed = sel.synthParams.speed;
		this.config.splitLevel = sel.synthParams.splitLevel;

		this.pauseSettings.minGapMs = sel.pauseSettings.minGapMs;
		this.pauseSettings.maxGapMs = sel.pauseSettings.maxGapMs;
		this.pauseSettings.betweenParagraphs = sel.pauseSettings.betweenParagraphs;

		if (sel.audioFile && sel.audioFile !== this.voiceChunks[0]?.audio_file) {
			const picked = this.voiceChunks.find((c) => c.audio_file === sel.audioFile);
			if (picked) {
				this.config.refAudioFilename = picked.audio_file;
				this.config.refText = picked.text_reference;
			}
		}

		// Apply the new voice only to chunks that haven't been generated yet,
		// so a profile switch while paused doesn't force a full rebuild.
		this.applyVoiceSelectionToPending(sel.randomChunk, sel.audioFile);
	}

	/** Wheel selection while generating/playing: swap refs on pending chunks only. */
	handleLiveVoiceWheelChange(sel: WheelSelection): void {
		const isActive = this.isGenerating || this.isPlaying;
		if (!isActive) {
			void this.handleVoiceWheelChange(sel);
			return;
		}

		const profile = this.voiceProfiles.find((p) => p.id === sel.profileId);
		if (profile && profile.id !== this.selectedProfileId) {
			this.selectedProfileId = profile.id;
			this.namePrefix = profile.name_prefix;
			void this.loadVoiceChunksForProfile(profile.id).then(() => {
				this.applyVoiceSelectionToPending(sel.randomChunk, sel.audioFile);
			});
			return;
		}

		this.applyVoiceSelectionToPending(sel.randomChunk, sel.audioFile);
	}

	/**
	 * Resolves the active profile id: current id if still valid, else a match by
	 * name, else the first available profile. Never returns an unknown id.
	 */
	resolveProfileId(profiles: VoiceProfile[]): string {
		if (this.selectedProfileId && profiles.some((p) => p.id === this.selectedProfileId)) {
			return this.selectedProfileId;
		}
		const byName = profiles.find((p) => p.name_prefix === this.namePrefix);
		if (byName) return byName.id;
		return profiles[0]?.id ?? '';
	}

	clearPlaylist(): void {
		this.cancelGeneration();
		this.releaseBlobs();
		this.isPlaying = false;
		this.isPaused = false;
		this.errorMessage = '';
		this.chunksGenerated = 0;
		this.totalChunks = 0;
		this.lastVoiceChunkIndex = null;
		this.generatedId = '';
		this.generatedConfigSig = '';
		this._chunkRefs = [];
	}

	releaseBlobs(): void {
		this.blobs = [];
		this._allChunks = [];
		this._nextChunkIndex = 0;
		this._chunkEndsParagraph = [];
		this._chunkVoiceIndices = [];
	}

	async forceRegenerate(id: string): Promise<void> {
		this.resetGenerationState(false);
		await this.generateTTS(id);
	}

	cancelGeneration(): void {
		if (this._generationAbort) {
			this._generationAbort.abort();
			this._generationAbort = null;
		}
		this._nextChunkPromise = null;
		this._generationSession++;
		this.isGenerating = false;
		this._allChunks = [];
		this._nextChunkIndex = 0;
	}

	private resetGenerationState(clearTextContents = false): void {
		this.cancelGeneration();
		this.releaseBlobs();
		this.isPlaying = false;
		this.isPaused = false;
		this.errorMessage = '';
		this.durationSeconds = null;
		this.chunksGenerated = 0;
		this.totalChunks = 0;
		this.lastVoiceChunkIndex = null;
		this.generatedId = '';
		this.generatedConfigSig = '';
		this._chunkRefs = [];
		if (clearTextContents) {
			this.textContents = [];
		}
	}

	fullReset(): void {
		this.resetGenerationState(true);
	}

	updatePendingVoiceRefs(voiceIndex: number | null): void {
		const start = this._nextChunkIndex;
		if (start >= this._allChunks.length) return;

		for (let i = start; i < this._allChunks.length; i++) {
			if (voiceIndex !== null && this.voiceChunks.length > 0) {
				const clamped = Math.min(voiceIndex, this.voiceChunks.length - 1);
				const v = this.voiceChunks[clamped];
				this._chunkRefs[i] = { refAudioFilename: v.audio_file, refText: v.text_reference };
				this._chunkVoiceIndices[i] = clamped;
			} else {
				this._chunkRefs[i] = {
					refAudioFilename: this.config.refAudioFilename,
					refText: this.config.refText
				};
				this._chunkVoiceIndices[i] = -1;
			}
		}

		if (this._chunkVoiceIndices.length > 0) {
			this.lastVoiceChunkIndex = this._chunkVoiceIndices[start] ?? null;
		}
	}

	/**
	 * Applies a voice selection to the chunks that haven't been synthesized yet,
	 * leaving already-generated audio untouched. Used when the active
	 * voice/profile changes mid-playback so generation resumes from the current
	 * chunk instead of rebuilding from the first one.
	 */
	applyVoiceSelectionToPending(randomChunk: boolean, audioFile?: string): void {
		let index = 0;
		if (randomChunk && this.voiceChunks.length > 0) {
			index = Math.floor(Math.random() * this.voiceChunks.length);
		} else if (audioFile) {
			const found = this.voiceChunks.findIndex((c) => c.audio_file === audioFile);
			index = found >= 0 ? found : 0;
		}
		this.updatePendingVoiceRefs(this.voiceChunks.length > 0 ? index : null);
	}

	getVoiceRef(): { refAudioFilename: string; refText: string } {
		if (this.config.randomChunk && this.voiceChunks.length > 0) {
			const v = this.voiceChunks[Math.floor(Math.random() * this.voiceChunks.length)];
			return { refAudioFilename: v.audio_file, refText: v.text_reference };
		}
		return {
			refAudioFilename: this.config.refAudioFilename,
			refText: this.config.refText
		};
	}

	async generateTTS(id: string): Promise<void> {
		if (this.textContents.length === 0) {
			return;
		}

		if (
			id === this.generatedId &&
			this.configSig === this.generatedConfigSig &&
			this.blobs.length > 0 &&
			!this.isGenerating
		) {
			this.errorMessage = '';
			this.isPlaying = true;
			return;
		}

		this.resetGenerationState(false);

		const session = ++this._generationSession;

		const textsToProcess = viewState.forceLanguageEnabled
			? await Promise.all(this.textContents.map((t) => translateText(t, viewState.language)))
			: this.textContents;

		const allChunks: string[] = [];
		const endsParagraph: boolean[] = [];
		for (const raw of textsToProcess) {
			const text = sanitizeForTTS(raw);
			const meta = splitTextIntoChunksMeta(text, this.config.splitLevel);
			for (const c of meta) {
				allChunks.push(c.text);
				endsParagraph.push(c.endsParagraph);
			}
		}

		if (allChunks.length === 0) return;

		this._chunkEndsParagraph = endsParagraph;

		this._chunkRefs = [];
		this._chunkVoiceIndices = [];
		for (let j = 0; j < allChunks.length; j++) {
			if (this.config.randomChunk && this.voiceChunks.length > 0) {
				const idx = Math.floor(Math.random() * this.voiceChunks.length);
				const v = this.voiceChunks[idx];
				this._chunkRefs.push({ refAudioFilename: v.audio_file, refText: v.text_reference });
				this._chunkVoiceIndices.push(idx);
			} else {
				this._chunkRefs.push({
					refAudioFilename: this.config.refAudioFilename,
					refText: this.config.refText
				});
				this._chunkVoiceIndices.push(-1);
			}
		}

		this.totalChunks = allChunks.length;
		this.isGenerating = true;
		this._allChunks = allChunks;
		this._nextChunkIndex = 1;

		const abort = new AbortController();
		this._generationAbort = abort;

		const loadingId = `tts:${id}`;
		loadingStore.start(loadingId, {
			source: 'frontend',
			module: 'tts',
			label: 'Generating speech',
			progress: { done: 0, total: allChunks.length }
		});

		try {
			const genStart = performance.now();
			const res = await generateSpeech(
				buildSpeechParams(
					this.config,
					allChunks[0],
					this._chunkRefs[0].refAudioFilename,
					this._chunkRefs[0].refText
				),
				abort.signal
			);
			const genElapsed = (performance.now() - genStart) / 1000;

			if (this._generationSession !== session) {
				loadingStore.remove(loadingId);
				return;
			}

			if (res.blob.size === 0) {
				throw new Error('Generated audio is empty (0 bytes)');
			}

			this._recordGenerationTime(genElapsed, res.durationSeconds);
			this.blobs.push(res.blob);
			this.chunksGenerated = 1;
			this.lastVoiceChunkIndex = this._chunkVoiceIndices[0];
			this.generatedId = id;
			this.generatedConfigSig = this.configSig;
			this.isPlaying = true;
			// The first blob is the gate: playback starts here and the rest of
			// the chunks generate ambiently while it plays.
			loadingStore.finish(loadingId);
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') {
				loadingStore.remove(loadingId);
				return;
			}
			if (this._generationSession !== session) {
				loadingStore.remove(loadingId);
				return;
			}
			this.errorMessage = err instanceof Error ? err.message : 'Failed to generate TTS audio';
			this.isGenerating = false;
			loadingStore.fail(loadingId, this.errorMessage);
			console.error('[TTS] Generation error:', err);
		} finally {
			if (this._generationAbort === abort) {
				this._generationAbort = null;
			}
		}
	}

	async generateFromClipboard(text: string): Promise<void> {
		if (!text.trim()) return;

		this.setTextContents([text]);
		await this.generateTTS('clipboard-direct');
	}

	/**
	 * Generates the next pending chunk. Single-flight: concurrent callers (the
	 * playback prefetch and the playback engine waiting for audio) receive the
	 * same in-flight promise, and it resolves `true` once a new chunk blob is
	 * available so callers can resume playback.
	 */
	generateNextChunk(): Promise<boolean> {
		if (this._nextChunkPromise !== null) {
			return this._nextChunkPromise;
		}

		// An initial `generateTTS` owns the abort controller; don't start a
		// parallel generation on top of it.
		if (this._generationAbort !== null) {
			return Promise.resolve(false);
		}

		const promise = this._runGenerateNextChunk().finally(() => {
			if (this._nextChunkPromise === promise) {
				this._nextChunkPromise = null;
			}
		});
		this._nextChunkPromise = promise;
		return promise;
	}

	private async _runGenerateNextChunk(): Promise<boolean> {
		if (this._nextChunkIndex >= this._allChunks.length || this._allChunks.length === 0) {
			this.isGenerating = false;
			return false;
		}

		const session = this._generationSession;
		const abort = new AbortController();
		this._generationAbort = abort;
		const i = this._nextChunkIndex;

		try {
			const genStart = performance.now();
			const res = await generateSpeech(
				buildSpeechParams(
					this.config,
					this._allChunks[i],
					this._chunkRefs[i]?.refAudioFilename ?? this.config.refAudioFilename,
					this._chunkRefs[i]?.refText ?? this.config.refText
				),
				abort.signal
			);
			const genElapsed = (performance.now() - genStart) / 1000;

			if (this._generationSession !== session) {
				return false;
			}

			if (res.blob.size === 0) {
				throw new Error('Generated audio is empty (0 bytes)');
			}

			this._recordGenerationTime(genElapsed, res.durationSeconds);
			this.blobs.push(res.blob);
			this.chunksGenerated = i + 1;
			this.lastVoiceChunkIndex = this._chunkVoiceIndices[i];
			this._nextChunkIndex = i + 1;
			return true;
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') {
				return false;
			}
			if (this._generationSession !== session) {
				return false;
			}
			this.errorMessage = err instanceof Error ? err.message : 'Failed to generate TTS audio';
			this.isGenerating = false;
			console.error('[TTS] Generation error:', err);
			return false;
		} finally {
			if (this._generationAbort === abort) {
				this._generationAbort = null;
			}
			if (this._generationSession === session && this._nextChunkIndex >= this._allChunks.length) {
				this.isGenerating = false;
			}
		}
	}

	cleanup(): void {
		this.fullReset();
		this._generationTimes = [];
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}
	}

	private addVoiceStageMessage(
		stage: 'downloading' | 'transcribing' | 'chunking',
		data: unknown
	): string {
		if (stage === 'downloading') return 'Downloading audio…';
		if (stage === 'transcribing') return 'Transcribing…';
		if (typeof data === 'object' && data !== null) {
			const { current, total } = data as { current?: unknown; total?: unknown };
			if (typeof current === 'number' && typeof total === 'number') {
				return `Creating chunks… ${current}/${total}`;
			}
		}
		return 'Creating chunks…';
	}

	async startAddVoice(): Promise<void> {
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}

		this.addVoiceLoading = true;
		this.addVoiceStatus = '';
		this.addVoiceMessage = '';

		const controller = new AbortController();
		this.abortController = controller;

		loadingStore.start('voice:add', {
			source: 'backend',
			module: 'tts',
			label: this.videoUrl || 'new voice',
			message: 'starting…'
		});

		try {
			const response = await addVoice(
				{
					url: this.videoUrl,
					segment: this.segment,
					name_prefix: this.namePrefix,
					chunk_count: this.chunkCount,
					image_src: this.imageSrc || undefined
				},
				controller.signal
			);

			for await (const { event, data } of parseSSE(response)) {
				if (event === 'error') {
					const message =
						typeof data === 'object' && data !== null && 'message' in data
							? String((data as { message: unknown }).message)
							: 'Add voice failed';
					throw new Error(message);
				}
				if (event === 'done') {
					this.addVoiceStatus = 'done';
					this.addVoiceMessage = 'Voice added';
					loadingStore.finish('voice:add');
				} else if (event === 'downloading' || event === 'transcribing' || event === 'chunking') {
					this.addVoiceStatus = event;
					this.addVoiceMessage = this.addVoiceStageMessage(event, data);
					let progress: { done: number; total: number } | null = null;
					if (event === 'chunking' && typeof data === 'object' && data !== null) {
						const { current, total } = data as { current?: unknown; total?: unknown };
						if (typeof current === 'number' && typeof total === 'number') {
							progress = { done: current, total };
						}
					}
					loadingStore.update('voice:add', { message: this.addVoiceMessage, progress });
				}
				viewState.subStatus = event;
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') {
				loadingStore.remove('voice:add');
				return;
			}
			const message = err instanceof Error ? err.message : 'Failed to add voice';
			this.errorMessage = message;
			this.addVoiceStatus = 'error';
			this.addVoiceMessage = message;
			loadingStore.fail('voice:add', message);
			console.error('[SSE] Error:', err);
		} finally {
			this.addVoiceLoading = false;
			this.abortController = null;
			viewState.subStatus = null;
		}
	}
}

export const ttsState = new TTSState();

// Central TTS error reporting: every site that writes `errorMessage` (the
// former mini-strip toast's only source) reaches the error center through
// this watcher, so the ~20 write sites needed no edits. `log: false`: the
// write sites already log the error on their own, and reporting must not
// duplicate it.
$effect.root(() => {
	$effect(() => {
		const message = ttsState.errorMessage;
		if (!message) return;
		errorStore.report(message, { feature: 'tts', userMessage: message, log: false });
	});
});
