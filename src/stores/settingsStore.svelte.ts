import { invoke, isTauri } from '@tauri-apps/api/core';
import { LazyStore } from '@tauri-apps/plugin-store';
import { isChatReasoningEffort, viewState } from '@/stores/viewStore.svelte';
import { playerStore } from '@/stores/playerStore.svelte';
import { scrapStore } from '@/stores/scrapStore.svelte';
import { ttsState, type TTSConfig } from '@/stores/ttsStore.svelte';
import {
	CARD_LAYOUT_DEFAULTS,
	ENTITY_GRID_COLUMNS_MAX,
	ENTITY_GRID_COLUMNS_MIN,
	YOUTUBE_SCRAPE_LIMIT_MAX,
	YOUTUBE_SCRAPE_LIMIT_MIN,
	type CardTab
} from '@/constants';
import { clampCardLayout } from '@/lib/utils/cardLayout';
import { normalizeCategoryIds } from '@/lib/utils/categoryIds';
import { LIBRA_STYLES } from '@/lib/utils/libraRequest';
import { clampWindowLevel } from '@/lib/utils/windowAnalysis';
import {
	LOG_LEVEL_NAMES,
	LOG_MODULES,
	syncLogFilters,
	type LogLevelName
} from '@/lib/utils/appLog';

const STORE_FILE = 'settings.json';
const SETTINGS_VERSION = 2;

const CARD_TABS: CardTab[] = ['profiles', 'domains', 'categories'];

const LANGUAGES = ['en', 'es', 'fr', 'de', 'pt', 'it', 'ja'] as const;

type PauseSettings = typeof ttsState.pauseSettings;

/**
 * Flags shared with other stores. `languagePersisted` is only set when a valid
 * language was loaded from disk, so the voice profile may seed the language on
 * the very first run but never override an already persisted one.
 */
export const settingsPersistence = {
	languagePersisted: false
};

let store: LazyStore | null = null;
let loaded = false;
let persistenceStarted = false;

// Snapshot the built-in defaults before any component can mutate them, so a
// partial persisted section can be deep-merged back onto a full shape.
const TTS_CONFIG_DEFAULTS: TTSConfig = clonePlain(ttsState.config);
const TTS_PAUSE_DEFAULTS: PauseSettings = clonePlain(ttsState.pauseSettings);

function clonePlain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deep-merge `patch` over `defaultValue`. Primitives only win when the type
 * matches, arrays are replaced wholesale, unknown keys are dropped.
 */
function mergeValue<T>(defaultValue: T, patch: unknown): T {
	if (Array.isArray(defaultValue)) {
		return (Array.isArray(patch) ? patch : defaultValue) as T;
	}
	if (isPlainObject(defaultValue)) {
		if (!isPlainObject(patch)) return defaultValue;
		const out: Record<string, unknown> = { ...defaultValue };
		for (const key of Object.keys(defaultValue)) {
			if (Object.prototype.hasOwnProperty.call(patch, key)) {
				out[key] = mergeValue(
					(defaultValue as Record<string, unknown>)[key],
					(patch as Record<string, unknown>)[key]
				);
			}
		}
		return out as T;
	}
	if (defaultValue === null || defaultValue === undefined) {
		return (patch === undefined ? defaultValue : patch) as T;
	}
	return (typeof patch === typeof defaultValue ? patch : defaultValue) as T;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function detectTauri(): boolean {
	try {
		return isTauri();
	} catch {
		return false;
	}
}

function serializeView() {
	return {
		language: viewState.language,
		aiProvider: viewState.aiProvider,
		aiUrl: viewState.aiUrl,
		aiModel: viewState.aiModel,
		opencodeModel: viewState.opencodeModel,
		llamaModelsDir: viewState.llamaModelsDir,
		phononModelsDir: viewState.phononModelsDir,
		llamaInferenceModel: viewState.llamaInferenceModel,
		llamaInferencePort: viewState.llamaInferencePort,
		llamaInferenceCtxSize: viewState.llamaInferenceCtxSize,
		llamaCacheRamMb: viewState.llamaCacheRamMb,
		llamaEmbeddingsModel: viewState.llamaEmbeddingsModel,
		llamaEmbeddingsPort: viewState.llamaEmbeddingsPort,
		categoryTopN: viewState.categoryTopN,
		categoryMinSimilarity: viewState.categoryMinSimilarity,
		categoryMargin: viewState.categoryMargin,
		embeddingFields: $state.snapshot(viewState.embeddingFields),
		embeddingStoreChunkText: viewState.embeddingStoreChunkText,
		chatSearchEnabled: viewState.chatSearchEnabled,
		chatSearchTables: viewState.chatSearchTables,
		chatSearchMaxResults: viewState.chatSearchMaxResults,
		chatSearchMaxDistance: viewState.chatSearchMaxDistance,
		chatSearchScope: viewState.chatSearchScope,
		chatAgentEnabled: viewState.chatAgentEnabled,
		chatToolChoice: viewState.chatToolChoice,
		chatAgentMaxIterations: viewState.chatAgentMaxIterations,
		chatAgentMinToolCalls: viewState.chatAgentMinToolCalls,
		chatAgentIterationEffort: viewState.chatAgentIterationEffort,
		chatAgentBriefEffort: viewState.chatAgentBriefEffort,
		chatAgentSearchContextChars: viewState.chatAgentSearchContextChars,
		chatAgentSnippetCapChars: viewState.chatAgentSnippetCapChars,
		chatAgentSearchResultCap: viewState.chatAgentSearchResultCap,
		chatAgentLinksResultCap: viewState.chatAgentLinksResultCap,
		chatAgentReadBodyCapChars: viewState.chatAgentReadBodyCapChars,
		chatAgentBriefBodyCapChars: viewState.chatAgentBriefBodyCapChars,
		conversationSystemPrompt: viewState.conversationSystemPrompt,
		conversationExtraUserPrompt: viewState.conversationExtraUserPrompt,
		conversationTemperature: viewState.conversationTemperature,
		conversationMaxTokens: viewState.conversationMaxTokens,
		conversationTopP: viewState.conversationTopP,
		conversationFrequencyPenalty: viewState.conversationFrequencyPenalty,
		conversationPresencePenalty: viewState.conversationPresencePenalty,
		windowLevel: viewState.windowLevel,
		autoAnalysisExcludedCategoryIds: $state.snapshot(viewState.autoAnalysisExcludedCategoryIds),
		thumbnailReductionMagnitud: viewState.thumbnailReductionMagnitud,
		markdownFontSize: viewState.markdownFontSize,
		primaryColor: viewState.primaryColor,
		backgroundColor: viewState.backgroundColor,
		toggles: {
			glowEnabled: viewState.glowEnabled,
			autoSpeechEnabled: viewState.autoSpeechEnabled,
			forceLanguageEnabled: viewState.forceLanguageEnabled,
			clipboardTtsEnabled: viewState.clipboardTtsEnabled,
			globalShortcutConsented: viewState.globalShortcutConsented,
			embeddingsEnabled: viewState.embeddingsEnabled,
			llamaAutoStart: viewState.llamaAutoStart,
			llamaReasoning: viewState.llamaReasoning,
			captureOnlyOnPaste: viewState.captureOnlyOnPaste,
			captureHotkeyFocusWindow: viewState.captureHotkeyFocusWindow,
			groupArticlesByProfile: viewState.groupArticlesByProfile
		},
		cardLayout: $state.snapshot(viewState.cardLayout),
		gridColumnsNarrow: viewState.gridColumnsNarrow,
		gridColumnsWide: viewState.gridColumnsWide,
		gridSnapEnabled: viewState.gridSnapEnabled,
		logLevel: viewState.logLevel,
		logModules: { ...viewState.logModules }
	};
}

function serializeScrap() {
	return {
		maxVideos: scrapStore.maxVideos,
		scrollLimit: scrapStore.scrollLimit,
		chromiumPath: scrapStore.chromiumPath
	};
}

function serializePlayer() {
	return {
		volume: playerStore.volume,
		autoShuffleOnEnd: playerStore.autoShuffleOnEnd,
		hoverCollapseDelayMs: playerStore.hoverCollapseDelayMs,
		hoverExpandDelayMs: playerStore.hoverExpandDelayMs
	};
}

function serializeTts() {
	return {
		selectedProfileId: ttsState.selectedProfileId,
		namePrefix: ttsState.namePrefix,
		config: $state.snapshot(ttsState.config),
		pauseSettings: $state.snapshot(ttsState.pauseSettings),
		prefetchDelaySeconds: ttsState.prefetchDelaySeconds,
		volumeWhileTTS: ttsState.volumeWhileTTS,
		volumeFadeMs: ttsState.volumeFadeMs,
		autoMinimizeWhileTTS: ttsState.autoMinimizeWhileTTS
	};
}

function applyView(raw: unknown): void {
	if (!isPlainObject(raw)) return;

	if ((LANGUAGES as readonly string[]).includes(raw.language as string)) {
		viewState.language = raw.language as typeof viewState.language;
		settingsPersistence.languagePersisted = true;
	}
	if (
		raw.aiProvider === 'llama' ||
		raw.aiProvider === 'openrouter' ||
		raw.aiProvider === 'opencode'
	) {
		viewState.aiProvider = raw.aiProvider;
	}
	if (typeof raw.aiUrl === 'string') viewState.aiUrl = raw.aiUrl;
	if (typeof raw.aiModel === 'string') viewState.aiModel = raw.aiModel;
	if (typeof raw.opencodeModel === 'string') viewState.opencodeModel = raw.opencodeModel;
	if (typeof raw.llamaModelsDir === 'string') viewState.llamaModelsDir = raw.llamaModelsDir;
	if (typeof raw.phononModelsDir === 'string' && raw.phononModelsDir.trim()) {
		viewState.phononModelsDir = raw.phononModelsDir;
	}
	if (typeof raw.llamaInferenceModel === 'string') {
		viewState.llamaInferenceModel = raw.llamaInferenceModel;
	}
	if (typeof raw.llamaInferencePort === 'number') {
		viewState.llamaInferencePort = clamp(Math.trunc(raw.llamaInferencePort), 1024, 65535);
	}
	if (typeof raw.llamaInferenceCtxSize === 'number') {
		viewState.llamaInferenceCtxSize = clamp(Math.trunc(raw.llamaInferenceCtxSize), 512, 131072);
	}
	if (typeof raw.llamaCacheRamMb === 'number') {
		viewState.llamaCacheRamMb = clamp(Math.trunc(raw.llamaCacheRamMb), 0, 65536);
	}
	if (typeof raw.llamaEmbeddingsModel === 'string') {
		viewState.llamaEmbeddingsModel = raw.llamaEmbeddingsModel;
	}
	if (typeof raw.llamaEmbeddingsPort === 'number') {
		viewState.llamaEmbeddingsPort = clamp(Math.trunc(raw.llamaEmbeddingsPort), 1024, 65535);
	}
	if (typeof raw.categoryTopN === 'number') {
		viewState.categoryTopN = clamp(Math.trunc(raw.categoryTopN), 1, 10);
	}
	if (typeof raw.categoryMinSimilarity === 'number') {
		viewState.categoryMinSimilarity = clamp(raw.categoryMinSimilarity, 0, 1);
		// Legacy default: the comparison now runs `topics + keywords` on both
		// sides (query and fed exemplars), so lift the old 0.35 default.
		if (raw.categoryMinSimilarity === 0.35) {
			viewState.categoryMinSimilarity = 0.5;
		}
	}
	if (typeof raw.categoryMargin === 'number') {
		viewState.categoryMargin = clamp(raw.categoryMargin, 0, 1);
	}
	if (typeof raw.chatSearchEnabled === 'boolean') {
		viewState.chatSearchEnabled = raw.chatSearchEnabled;
	}
	if (Array.isArray(raw.embeddingFields)) {
		const fields = raw.embeddingFields
			.filter((field): field is string => typeof field === 'string')
			.map((field) => field.trim())
			.filter(Boolean);
		if (fields.length > 0) {
			viewState.embeddingFields = fields;
		}
	}
	if (typeof raw.embeddingStoreChunkText === 'boolean') {
		viewState.embeddingStoreChunkText = raw.embeddingStoreChunkText;
	}
	if (typeof raw.chatSearchTables === 'string') {
		viewState.chatSearchTables = raw.chatSearchTables;
	}
	if (typeof raw.chatSearchMaxResults === 'number') {
		viewState.chatSearchMaxResults = clamp(Math.trunc(raw.chatSearchMaxResults), 1, 20);
	}
	if (typeof raw.chatSearchMaxDistance === 'number') {
		viewState.chatSearchMaxDistance = clamp(raw.chatSearchMaxDistance, 0, 2);
	}
	if (raw.chatSearchScope === 'view' || raw.chatSearchScope === 'library') {
		viewState.chatSearchScope = raw.chatSearchScope;
	}
	if (typeof raw.chatAgentEnabled === 'boolean') {
		viewState.chatAgentEnabled = raw.chatAgentEnabled;
	}
	if (raw.chatToolChoice === 'auto' || raw.chatToolChoice === 'required') {
		viewState.chatToolChoice = raw.chatToolChoice;
	}
	if (typeof raw.chatAgentMaxIterations === 'number') {
		viewState.chatAgentMaxIterations = clamp(Math.trunc(raw.chatAgentMaxIterations), 1, 20);
	}
	if (typeof raw.chatAgentMinToolCalls === 'number') {
		viewState.chatAgentMinToolCalls = clamp(Math.trunc(raw.chatAgentMinToolCalls), 0, 10);
	}
	if (isChatReasoningEffort(raw.chatAgentIterationEffort)) {
		viewState.chatAgentIterationEffort = raw.chatAgentIterationEffort;
	}
	if (isChatReasoningEffort(raw.chatAgentBriefEffort)) {
		viewState.chatAgentBriefEffort = raw.chatAgentBriefEffort;
	}
	if (typeof raw.chatAgentSearchContextChars === 'number') {
		viewState.chatAgentSearchContextChars = clamp(
			Math.trunc(raw.chatAgentSearchContextChars),
			20,
			500
		);
	}
	if (typeof raw.chatAgentSnippetCapChars === 'number') {
		viewState.chatAgentSnippetCapChars = clamp(Math.trunc(raw.chatAgentSnippetCapChars), 100, 2000);
	}
	if (typeof raw.chatAgentSearchResultCap === 'number') {
		viewState.chatAgentSearchResultCap = clamp(Math.trunc(raw.chatAgentSearchResultCap), 1, 50);
	}
	if (typeof raw.chatAgentLinksResultCap === 'number') {
		viewState.chatAgentLinksResultCap = clamp(Math.trunc(raw.chatAgentLinksResultCap), 1, 100);
	}
	if (typeof raw.chatAgentReadBodyCapChars === 'number') {
		viewState.chatAgentReadBodyCapChars = clamp(
			Math.trunc(raw.chatAgentReadBodyCapChars),
			1000,
			50000
		);
	}
	if (typeof raw.chatAgentBriefBodyCapChars === 'number') {
		viewState.chatAgentBriefBodyCapChars = clamp(
			Math.trunc(raw.chatAgentBriefBodyCapChars),
			300,
			50000
		);
	}
	if (typeof raw.conversationSystemPrompt === 'string') {
		viewState.conversationSystemPrompt = raw.conversationSystemPrompt;
	}
	if (typeof raw.conversationExtraUserPrompt === 'string') {
		viewState.conversationExtraUserPrompt = raw.conversationExtraUserPrompt;
	}
	if (typeof raw.conversationTemperature === 'number') {
		viewState.conversationTemperature = clamp(raw.conversationTemperature, 0, 2);
	}
	if (typeof raw.conversationMaxTokens === 'number') {
		viewState.conversationMaxTokens = clamp(Math.trunc(raw.conversationMaxTokens), 100, 16000);
	}
	if (typeof raw.conversationTopP === 'number') {
		viewState.conversationTopP = clamp(raw.conversationTopP, 0, 1);
	}
	if (typeof raw.conversationFrequencyPenalty === 'number') {
		viewState.conversationFrequencyPenalty = clamp(raw.conversationFrequencyPenalty, -2, 2);
	}
	if (typeof raw.conversationPresencePenalty === 'number') {
		viewState.conversationPresencePenalty = clamp(raw.conversationPresencePenalty, -2, 2);
	}
	if (typeof raw.windowLevel === 'number') {
		viewState.windowLevel = clampWindowLevel(raw.windowLevel);
	}
	if (Array.isArray(raw.autoAnalysisExcludedCategoryIds)) {
		viewState.autoAnalysisExcludedCategoryIds = normalizeCategoryIds(
			raw.autoAnalysisExcludedCategoryIds.filter((id): id is string => typeof id === 'string')
		);
	}
	if (typeof raw.thumbnailReductionMagnitud === 'number') {
		viewState.thumbnailReductionMagnitud = clamp(Math.trunc(raw.thumbnailReductionMagnitud), 1, 8);
	}
	if (typeof raw.markdownFontSize === 'number') {
		viewState.setMarkdownFontSize(raw.markdownFontSize);
	}
	if (typeof raw.primaryColor === 'string') viewState.primaryColor = raw.primaryColor;
	if (typeof raw.backgroundColor === 'string') viewState.backgroundColor = raw.backgroundColor;

	const toggles = isPlainObject(raw.toggles) ? raw.toggles : {};
	if (typeof toggles.glowEnabled === 'boolean') {
		viewState.glowEnabled = toggles.glowEnabled;
	}
	if (typeof toggles.autoSpeechEnabled === 'boolean') {
		viewState.autoSpeechEnabled = toggles.autoSpeechEnabled;
	}
	if (typeof toggles.forceLanguageEnabled === 'boolean') {
		viewState.forceLanguageEnabled = toggles.forceLanguageEnabled;
	}
	if (typeof toggles.clipboardTtsEnabled === 'boolean') {
		viewState.clipboardTtsEnabled = toggles.clipboardTtsEnabled;
	}
	if (typeof toggles.globalShortcutConsented === 'boolean') {
		viewState.globalShortcutConsented = toggles.globalShortcutConsented;
	}
	if (typeof toggles.embeddingsEnabled === 'boolean') {
		viewState.embeddingsEnabled = toggles.embeddingsEnabled;
	}
	if (typeof toggles.llamaAutoStart === 'boolean') {
		viewState.llamaAutoStart = toggles.llamaAutoStart;
	}
	if (typeof toggles.llamaReasoning === 'boolean') {
		viewState.llamaReasoning = toggles.llamaReasoning;
	}
	if (typeof toggles.captureOnlyOnPaste === 'boolean') {
		viewState.captureOnlyOnPaste = toggles.captureOnlyOnPaste;
	}
	if (typeof toggles.captureHotkeyFocusWindow === 'boolean') {
		viewState.captureHotkeyFocusWindow = toggles.captureHotkeyFocusWindow;
	}
	if (typeof toggles.groupArticlesByProfile === 'boolean') {
		viewState.groupArticlesByProfile = toggles.groupArticlesByProfile;
	}

	// Card layout: merge each tab section over the defaults so a partial or
	// legacy persisted shape still produces a complete CardLayout.
	const cardLayout = isPlainObject(raw.cardLayout) ? raw.cardLayout : {};
	for (const tab of CARD_TABS) {
		const rawLayout = cardLayout[tab];
		if (!isPlainObject(rawLayout)) continue;
		viewState.cardLayout[tab] = clampCardLayout(mergeValue(CARD_LAYOUT_DEFAULTS[tab], rawLayout));
	}

	// Entity grid: responsive column counts and row snapping.
	if (typeof raw.gridColumnsNarrow === 'number') {
		viewState.gridColumnsNarrow = clamp(
			Math.trunc(raw.gridColumnsNarrow),
			ENTITY_GRID_COLUMNS_MIN,
			ENTITY_GRID_COLUMNS_MAX
		);
	}
	if (typeof raw.gridColumnsWide === 'number') {
		viewState.gridColumnsWide = clamp(
			Math.trunc(raw.gridColumnsWide),
			ENTITY_GRID_COLUMNS_MIN,
			ENTITY_GRID_COLUMNS_MAX
		);
	}
	if (typeof raw.gridSnapEnabled === 'boolean') viewState.gridSnapEnabled = raw.gridSnapEnabled;

	// Durable-log filters (dev-only UI, but persisted like any other setting).
	if (LOG_LEVEL_NAMES.includes(raw.logLevel as LogLevelName)) {
		viewState.logLevel = raw.logLevel as LogLevelName;
	}
	if (isPlainObject(raw.logModules)) {
		for (const module of LOG_MODULES) {
			if (typeof raw.logModules[module] === 'boolean') {
				viewState.logModules[module] = raw.logModules[module];
			}
		}
	}
}

function applyScrap(raw: unknown): void {
	if (!isPlainObject(raw)) return;

	if (typeof raw.maxVideos === 'number') {
		scrapStore.maxVideos = clamp(Math.trunc(raw.maxVideos), 1, 50);
	}
	if (typeof raw.scrollLimit === 'number') {
		scrapStore.scrollLimit = clamp(
			Math.trunc(raw.scrollLimit),
			YOUTUBE_SCRAPE_LIMIT_MIN,
			YOUTUBE_SCRAPE_LIMIT_MAX
		);
	}
	if (typeof raw.chromiumPath === 'string') {
		scrapStore.chromiumPath = raw.chromiumPath;
	}
}

function applyPlayer(raw: unknown): void {
	if (!isPlainObject(raw)) return;

	if (typeof raw.volume === 'number') {
		playerStore.volume = clamp(Math.trunc(raw.volume), 0, 100);
	}
	if (typeof raw.autoShuffleOnEnd === 'boolean') {
		playerStore.autoShuffleOnEnd = raw.autoShuffleOnEnd;
	}
	// Ranges mirror the sliders in VoiceSettingsModal → Playback.
	if (typeof raw.hoverCollapseDelayMs === 'number') {
		playerStore.hoverCollapseDelayMs = clamp(Math.trunc(raw.hoverCollapseDelayMs), 0, 10000);
	}
	if (typeof raw.hoverExpandDelayMs === 'number') {
		playerStore.hoverExpandDelayMs = clamp(Math.trunc(raw.hoverExpandDelayMs), 0, 10000);
	}
}

function applyTts(raw: unknown): void {
	if (!isPlainObject(raw)) return;

	const mergedConfig = mergeValue(TTS_CONFIG_DEFAULTS, raw.config);
	mergedConfig.splitLevel = clamp(
		Math.trunc(mergedConfig.splitLevel),
		0,
		3
	) as TTSConfig['splitLevel'];
	// mergeValue accepts any same-typed string, so narrow the union explicitly.
	// Validate before assigning: mutating the object after it became the
	// `$state` value would bypass the proxy's set trap.
	if (mergedConfig.engine !== 'phonon' && mergedConfig.engine !== 'libra') {
		mergedConfig.engine = 'omnivoice';
	}
	mergedConfig.phononTemperature = clamp(
		typeof mergedConfig.phononTemperature === 'number' ? mergedConfig.phononTemperature : 0.3,
		0,
		1
	);
	if (typeof mergedConfig.phononVoice !== 'string') mergedConfig.phononVoice = '';
	if (typeof mergedConfig.libraVoice !== 'string' || !mergedConfig.libraVoice) {
		mergedConfig.libraVoice = 'nina';
	}
	if (
		typeof mergedConfig.libraStyle !== 'string' ||
		(mergedConfig.libraStyle !== '' &&
			!(LIBRA_STYLES as readonly string[]).includes(mergedConfig.libraStyle))
	) {
		mergedConfig.libraStyle = '';
	}
	if (mergedConfig.libraPace !== 'slow' && mergedConfig.libraPace !== 'fast') {
		mergedConfig.libraPace = '';
	}
	// No persisted language yet: follow the app language instead of the
	// engine's script-based auto-detection (latin text would become English).
	const persistedConfig = isPlainObject(raw.config) ? raw.config : {};
	if (typeof persistedConfig.libraLang !== 'string') {
		mergedConfig.libraLang = viewState.language.toLowerCase().slice(0, 2) || 'auto';
	}
	if (typeof mergedConfig.libraLang !== 'string' || !mergedConfig.libraLang) {
		mergedConfig.libraLang = 'auto';
	}
	mergedConfig.libraSeed = clamp(
		typeof mergedConfig.libraSeed === 'number' ? Math.trunc(mergedConfig.libraSeed) : 0,
		0,
		2147483647
	);
	mergedConfig.libraTemperature = clamp(
		typeof mergedConfig.libraTemperature === 'number' ? mergedConfig.libraTemperature : 1,
		0.1,
		2
	);
	mergedConfig.libraGap = clamp(
		typeof mergedConfig.libraGap === 'number' ? mergedConfig.libraGap : 0.3,
		0,
		5
	);
	ttsState.config = mergedConfig;

	ttsState.pauseSettings = mergeValue(TTS_PAUSE_DEFAULTS, raw.pauseSettings);

	if (typeof raw.prefetchDelaySeconds === 'number') {
		ttsState.prefetchDelaySeconds = clamp(raw.prefetchDelaySeconds, 0, 30);
	}

	// Ranges mirror the sliders in VoiceSettingsModal → Playback.
	if (typeof raw.volumeWhileTTS === 'number') {
		ttsState.volumeWhileTTS = clamp(Math.trunc(raw.volumeWhileTTS), 0, 30);
	}
	if (typeof raw.volumeFadeMs === 'number') {
		ttsState.volumeFadeMs = clamp(Math.trunc(raw.volumeFadeMs), 0, 2000);
	}
	if (typeof raw.autoMinimizeWhileTTS === 'boolean') {
		ttsState.autoMinimizeWhileTTS = raw.autoMinimizeWhileTTS;
	}

	if (typeof raw.selectedProfileId === 'string') {
		ttsState.selectedProfileId = raw.selectedProfileId;
	}
	if (typeof raw.namePrefix === 'string') {
		ttsState.namePrefix = raw.namePrefix;
	}
}

/**
 * Loads settings from disk and applies them to the stores. No-op outside Tauri
 * (e.g. plain browser dev server).
 */
export async function loadSettings(): Promise<void> {
	if (loaded || !detectTauri()) return;
	store = new LazyStore(STORE_FILE, { autoSave: true });
	loaded = true;

	try {
		// Fetch all sections in parallel (one round-trip instead of four) and
		// apply them in the original order to keep hydration semantics.
		const [view, scrap, tts, player] = await Promise.all([
			store.get<unknown>('view'),
			store.get<unknown>('scrap'),
			store.get<unknown>('tts'),
			store.get<unknown>('player')
		]);
		applyView(view);
		applyScrap(scrap);
		applyTts(tts);
		applyPlayer(player);
		store.set('version', SETTINGS_VERSION).catch((err) => {
			console.warn('[settings] failed to save version', err);
		});
	} catch (err) {
		console.warn('[settings] failed to load settings', err);
	}
}

/**
 * Registers the write effects. Must be called after {@link loadSettings} so the
 * initial effect run does not persist during hydration.
 */
export function startSettingsPersistence(): void {
	if (!store || persistenceStarted) return;
	persistenceStarted = true;

	const activeStore = store;
	$effect.root(() => {
		$effect(() => {
			void activeStore.set('view', serializeView()).catch(warnWriteFailure);
		});
		$effect(() => {
			void activeStore.set('scrap', serializeScrap()).catch(warnWriteFailure);
		});
		// The scraper lives in Rust: hand it the Chromium path whenever it
		// changes so the next browser launch uses the configured binary.
		$effect(() => {
			const path = scrapStore.chromiumPath;
			void invoke('set_youtube_browser_path', { path: path.trim() || null }).catch(
				warnWriteFailure
			);
		});
		$effect(() => {
			void activeStore.set('tts', serializeTts()).catch(warnWriteFailure);
		});
		$effect(() => {
			void activeStore.set('player', serializePlayer()).catch(warnWriteFailure);
		});
		// Mirror the durable-log filters into Rust on startup (right after
		// hydration) and on every change: the level gates the Rust macros and
		// the module map gates the fern filter. The webview side is gated by
		// the appLog wrapper, which reads the live settings directly.
		$effect(() => {
			void syncLogFilters();
		});
	});
}

function warnWriteFailure(err: unknown): void {
	console.warn('[settings] failed to save settings', err);
}
