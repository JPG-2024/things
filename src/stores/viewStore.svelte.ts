import { getYouTubeThumbnailUrl } from '@/lib/utils/youtube';
import { isoDateDaysAgo } from '@/lib/utils/date';
import {
	CARD_LAYOUT_DEFAULTS,
	ENTITY_GRID_COLUMNS_MAX,
	ENTITY_GRID_COLUMNS_MIN,
	MARKDOWN_FONT_SIZE_DEFAULT,
	MARKDOWN_FONT_SIZE_MAX,
	MARKDOWN_FONT_SIZE_MIN,
	type CardLayout,
	type CardTab
} from '@/constants';
import { clampCardLayout } from '@/lib/utils/cardLayout';
import { DEFAULT_WINDOW_LEVEL } from '@/lib/utils/windowAnalysis';
import { getProfiles } from '@/stores/webStore';
import type { ArticleRecord, WebStoreCategoryRecord } from '@/stores/webStore';
import type { LlamaServerStatus } from '@/lib/utils/llamaModels';
import type { AnalysisType } from '@/types/articleAnalysis.types';
import type { LogLevelName, LogModule } from '@/lib/utils/appLog';
// Type-only cycle: tabAnimationStore imports PROFILE_ARTICLE_TABS at runtime,
// but the id union lives there. Erased on emit, so no runtime cycle.
import type { ProfileArticleTabId } from './tabAnimationStore.svelte';

export interface RawSearchMatch {
	before: string;
	matchText: string;
	after: string;
}

export interface RawSearchResult {
	article: ArticleRecord;
	match: RawSearchMatch;
}

export type ArticleContentMode = 'both' | 'thumbnail' | 'title';

// Where inference requests are sent: local llama.cpp, OpenRouter, or OpenCode Go.
export type AiProvider = 'llama' | 'openrouter' | 'opencode';

// Reasoning effort for chat requests; 'none' disables thinking and each
// non-none level is forwarded as-is to the selected provider.
export type ChatReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export const CHAT_REASONING_EFFORT_OPTIONS: Array<{
	label: string;
	value: ChatReasoningEffort;
}> = [
	{ label: 'None', value: 'none' },
	{ label: 'Low', value: 'low' },
	{ label: 'Medium', value: 'medium' },
	{ label: 'High', value: 'high' }
];

export function isChatReasoningEffort(value: unknown): value is ChatReasoningEffort {
	return value === 'none' || value === 'low' || value === 'medium' || value === 'high';
}

/** Analysis type shown in the article's AnalysisPanel. */
export type AnalysisTabId = AnalysisType;

export type LayoutKey = 'row' | 'grid';

export interface MasonryPreset {
	key: LayoutKey;
	columns: number;
	contentMode: ArticleContentMode;
	padding: string;
	rowHeight?: number;
}

// Ordered presets switched with ArrowUp/ArrowDown over the article grids.
// `key` selects the visual style rendered by ArticleItem, `columns` is a
// responsive target (clamped down on narrow windows), and `contentMode`
// decides whether images/text are shown.
export const MASONRY_PRESETS: MasonryPreset[] = [
	{ key: 'grid', columns: 4, contentMode: 'thumbnail', padding: '2rem 4rem' },
	{ key: 'row', columns: 1, contentMode: 'both', padding: '1rem', rowHeight: 80 }
];

// Icon and label per preset for the vertical preset rail in ArticleList. Keyed
// by LayoutKey since presets can share a key; tabs are identified by index.
export const MASONRY_PRESET_ICONS: Record<LayoutKey, string> = {
	row: 'LayoutList',
	grid: 'LayoutGrid'
};

export const MASONRY_PRESET_LABELS: Record<LayoutKey, string> = {
	row: 'Row',
	grid: 'Thumbnails'
};

type language = 'en' | 'es' | 'fr' | 'de' | 'pt' | 'it' | 'ja';

export const DEFAULT_PRIMARY_COLOR = 'rgb(255, 255, 255)';
export const DEFAULT_BG_COLOR = 'rgb(155, 93, 194)';

const ENV_LLAMA_URL = import.meta.env.VITE_LLAMA_URL ?? 'http://127.0.0.1:8080';
const ENV_EMBEDDINGS_URL = import.meta.env.VITE_EMBEDDINGS_URL ?? 'http://127.0.0.1:8083';

function envPort(url: string, fallback: number): number {
	try {
		const port = new URL(url).port;
		return port ? Number(port) : fallback;
	} catch {
		return fallback;
	}
}

/**
 * Built-in system prompt of the chat/voice conversations: what runs when the
 * editor field is cleared.
 */
export const CONVERSATION_SYSTEM_PROMPT_DEFAULT = `You are a concise conversational assistant.

Rules:
	- Never acknowledge the request with phrases like: "Sure" "Of course" "Here's what you asked for" "I'd be happy to" "Certainly".
	- Do not apologize unless necessary.
	- Do not add introductions or conclusions.
	- if user ask for code or commands, give codeblocks examples
	`;

/** Built-in sampling params of the conversation requests. */
export const CONVERSATION_SAMPLING_DEFAULTS: {
	temperature: number;
	maxTokens: number;
	topP: number;
	frequencyPenalty: number;
	presencePenalty: number;
} = {
	temperature: 1,
	maxTokens: 5000,
	topP: 1,
	frequencyPenalty: 0,
	presencePenalty: 0
};

/**
 * The system prompt a conversation request must send: the stored value, or the
 * built-in default when it is empty (same contract as `resolvePrompt` in
 * `promptText.ts`, so a cleared field never sends a blank prompt).
 */
export function resolveConversationSystemPrompt(value: string): string {
	return value.trim() || CONVERSATION_SYSTEM_PROMPT_DEFAULT;
}

export const PROFILE_ARTICLE_TABS: {
	id: ProfileArticleTabId;
	label: string;
	icon: string;
}[] = [
	{ id: 'articles', label: 'Articles', icon: 'LayoutGrid' },
	{ id: 'music', label: 'Music', icon: 'Music' },
	{ id: 'categories', label: 'Categories', icon: 'Tags' },
	{ id: 'profiles', label: 'Profiles', icon: 'Users' },
	{ id: 'domains', label: 'Domains', icon: 'Globe' }
];

/** Analysis types offered inside the article's AnalysisPanel. */
export const ANALYSIS_TABS = [
	{ id: 'summary', label: 'Summary', icon: 'FileText' },
	{ id: 'takeaways', label: 'Takeaways', icon: 'ListChecks' }
];

export function rgbToHue(rgb: string): number {
	const match = rgb.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
	if (!match) return 0;
	const r = +match[1] / 255;
	const g = +match[2] / 255;
	const b = +match[3] / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const delta = max - min;
	if (delta === 0) return 0;
	let hue: number;
	if (max === r) hue = ((g - b) / delta) % 6;
	else if (max === g) hue = (b - r) / delta + 2;
	else hue = (r - g) / delta + 4;
	hue *= 60;
	return hue < 0 ? hue + 360 : hue;
}

class ViewState {
	language = $state<language>('es');
	loading = $state(false);
	loaded = $state(false);
	/**
	 * Durable-log filters (Settings → Logging, dev only). The level gates the
	 * `appLog` wrapper and the Rust macros; the module map silences whole
	 * features. Live status (the loading float) is never affected by these.
	 */
	logLevel = $state<LogLevelName>(import.meta.env.DEV ? 'debug' : 'info');
	logModules = $state<Record<LogModule, boolean>>({
		inference: true,
		tts: true,
		runner: true,
		db: true,
		capture: true,
		ui: true
	});
	processingUrl = $state(false);
	subStatus = $state<string | null>(null);
	collapseProfiles = $state(false);
	masonryArticlesPresetIndex = $state(0);
	cardLayout = $state<Record<CardTab, CardLayout>>({
		profiles: { ...CARD_LAYOUT_DEFAULTS.profiles },
		domains: { ...CARD_LAYOUT_DEFAULTS.domains },
		categories: { ...CARD_LAYOUT_DEFAULTS.categories }
	});

	/**
	 * Responsive entity grid (Profiles/Domains/Categories): column counts used
	 * below/above the container-query breakpoint of `ProfileList.svelte`.
	 */
	gridColumnsNarrow = $state(2);
	gridColumnsWide = $state(3);
	/** Rows of the entity grid snap to the top of the dashboard scrollport. */
	gridSnapEnabled = $state(true);

	/** Updates one column count of the entity grid, clamped onto its bounds. */
	setGridColumnCount(kind: 'narrow' | 'wide', value: number): void {
		const clamped = Math.min(
			ENTITY_GRID_COLUMNS_MAX,
			Math.max(
				ENTITY_GRID_COLUMNS_MIN,
				Math.trunc(Number.isFinite(value) ? value : ENTITY_GRID_COLUMNS_MIN)
			)
		);
		if (kind === 'narrow') this.gridColumnsNarrow = clamped;
		else this.gridColumnsWide = clamped;
	}

	/** Updates one tab's card layout, clamped onto its bounds. */
	setCardLayout(tab: CardTab, patch: Partial<CardLayout>): void {
		this.cardLayout[tab] = clampCardLayout({ ...this.cardLayout[tab], ...patch });
	}

	get masonryPreset(): MasonryPreset {
		return MASONRY_PRESETS[this.masonryArticlesPresetIndex] ?? MASONRY_PRESETS[0];
	}

	get masonryArticlesContentMode(): ArticleContentMode {
		return this.masonryPreset.contentMode;
	}

	url = $state<string | null>(null);
	currentProfileId = $state<string | null>(null);
	hoveredProfileName = $state<string | null>(null);
	hoveredProfileId = $state<string | null>(null);
	hoveredPictureSrc = $state<string | null>(null);
	hoveredArticleUrl = $state<string | null>(null);
	// true mientras hay un overlay modal/drawer/modo a pantalla completa. Lo
	// mantiene `+layout.svelte` desde su `blurActive`; los hotkeys de componentes
	// lo consultan para no dispararse por debajo de un overlay.
	overlayOpen = $state(false);

	messages = $state<Message[]>([]);

	aiProvider = $state<AiProvider>('llama');
	aiUrl = $state<string>('');
	aiModel = $state('liquid/lfm-2.5-1.2b-thinking:free');
	// OpenCode Go provider: model id from https://opencode.ai/inference/v1/models.
	opencodeModel = $state<string>('');

	llamaModelsDir = $state<string>('');
	/**
	 * Hand-downloaded Phonon checkpoint directory (`config.json` +
	 * `tokenizer.json` + weights), validated by `tts_validate_checkpoint`.
	 * Picked in TTS settings (`VoiceSettingsModal`) while the engine is
	 * `phonon`; empty until the user supplies a checkpoint.
	 */
	phononModelsDir = $state<string>('');
	llamaInferenceModel = $state<string>('');
	llamaInferencePort = $state(envPort(ENV_LLAMA_URL, 8080));
	// llama-server memory tuning: context window in tokens and prompt-cache
	// budget in MiB. Both only take effect when a server (re)starts.
	llamaInferenceCtxSize = $state(32768);
	llamaCacheRamMb = $state(1024);
	// Whether the inference server allows/emits thinking (`--reasoning on|off`).
	// Only takes effect when the server (re)starts.
	llamaReasoning = $state(false);
	llamaEmbeddingsModel = $state<string>('');
	llamaEmbeddingsPort = $state(envPort(ENV_EMBEDDINGS_URL, 8083));
	llamaAutoStart = $state(true);
	llamaBaseUrl = $derived(`http://127.0.0.1:${this.llamaInferencePort}`);
	embeddingsBaseUrl = $derived(`http://127.0.0.1:${this.llamaEmbeddingsPort}`);

	primaryColor = $state(DEFAULT_PRIMARY_COLOR);
	backgroundColor = $state(DEFAULT_BG_COLOR);
	// Text-shadow and icon drop-shadow glow effects across the UI. Toggled from
	// the dashboard toolbar; +layout.svelte mirrors it onto an `html` class.
	glowEnabled = $state(true);
	tintHue = $derived(rgbToHue(this.backgroundColor));
	primaryTintHue = $derived(rgbToHue(this.primaryColor));
	blur = $state(false);
	// "Read copied text": the dashboard title click and the global clipboard
	// shortcut speak copied prose instead of capturing it. URL lists still go
	// through the capture pipeline.
	clipboardTtsEnabled = $state(false);
	// True once the user has accepted the OS global-shortcut binding. Set by the
	// first-run prompt so later launches can probe silently instead of asking
	// again (the desktop remembers the consent either way).
	globalShortcutConsented = $state(false);
	forceLanguageEnabled = $state(false);
	thumbnailReductionMagnitud = $state(2);
	embeddingsEnabled = $state(false);
	embeddingsProcessed = $state(false);
	embeddingsLoading = $state(false);
	// Indexing defaults (Settings → Embeddings). Every field of the analysis
	// payload is indexed in a table with the same name, so `summary` keeps the
	// window summaries.
	embeddingFields = $state<string[]>(['summary']);
	embeddingStoreChunkText = $state(true);
	embeddingsServiceUp = $state(false);
	inferenceServiceUp = $state(false);
	/** Chromium availability for the embedded scrapers (articles + YouTube). */
	scrapBrowserUp = $state(false);
	ttsServiceUp = $state(false);
	ttsAuthRequired = $state(false);
	whisperServiceUp = $state(false);
	llamaServersStatus = $state<LlamaServerStatus[]>([]);
	categoryTopN = $state(1);
	// Window level of the analysis: an index into `WINDOW_DIVISOR_LADDER`. It
	// applies to raw text and YouTube videos; web articles split by markdown
	// headings and have no knob.
	windowLevel = $state(DEFAULT_WINDOW_LEVEL);
	/** Analysis type shown in AnalysisPanel. Persisted by `settingsStore`. */
	analysisTab = $state<AnalysisTabId>('summary');
	/**
	 * Category ids whose profiles skip automatic analysis. Empty by default;
	 * the built-in `music` category will seed it later. The analysis rerun is
	 * always available as the explicit opt-in.
	 */
	autoAnalysisExcludedCategoryIds = $state<string[]>([]);
	// Both sides of the category comparison are `title + summary` embeddings
	// (query and fed exemplars), so the threshold sits higher than the old
	// name/description-vs-document value of 0.35.
	categoryMinSimilarity = $state(0.5);
	// Minimum top1-top2 similarity gap required to assign a category. Below it
	// the result is ambiguous and nothing is assigned.
	categoryMargin = $state(0.05);
	autoSpeechEnabled = $state(false);
	// When active, pasting a URL on the dashboard captures the article in the
	// background instead of navigating to it.
	captureOnlyOnPaste = $state(false);
	// Bring the window forward when the OS-global capture shortcut fires. The
	// shortcut itself always captures; this only controls the focus side effect.
	captureHotkeyFocusWindow = $state(false);
	// Chat retrieval over the LanceDB embedding tables. `tables` is
	// a comma-separated list of task ids; a table that was never indexed is
	// simply skipped by the search.
	chatSearchEnabled = $state(false);
	// `summary` matches the user's message against the window summaries.
	chatSearchTables = $state('summary');
	// How many chunks (and therefore source articles) a retrieval may return.
	chatSearchMaxResults = $state(5);
	// L2 distance cutoff for retrieved chunks (same metric the similar-
	// embeddings components filter on; 0 = identical, larger = less similar).
	chatSearchMaxDistance = $state(0.6);
	// `view` narrows retrieval to what is on screen (the open article, profile
	// or category); `library` always searches every indexed chunk.
	chatSearchScope = $state<'view' | 'library'>('view');
	// Chat reasoning effort sent with every request; the provider
	// adapters translate `reasoning_effort` into their own native fields.
	chatReasoningEffort = $state<ChatReasoningEffort>('none');
	// Agent loop: let the chat call search/read tools instead of answering in
	// one completion. Requires a tool-aware template (llama-server needs --jinja).
	chatAgentEnabled = $state(false);
	// `required` forces a tool call before the model may produce a final answer.
	chatToolChoice = $state<'auto' | 'required'>('auto');
	// Upper bound of tool-call iterations in one chat turn.
	chatAgentMaxIterations = $state(8);
	// Distinct, successful tool calls required before a final answer is accepted.
	chatAgentMinToolCalls = $state(0);
	// Reasoning effort per agent call type. The conclusion follows the chat
	// header's effort (the Lightbulb), which also drives plain answers.
	chatAgentIterationEffort = $state<ChatReasoningEffort>('none');
	chatAgentBriefEffort = $state<ChatReasoningEffort>('none');
	// Agent tool caps (Settings → Chat context): how much raw context the
	// search snippets carry, how big one snippet/result list may get and how
	// much of a body a single read may return.
	chatAgentSearchContextChars = $state(60);
	chatAgentSnippetCapChars = $state(300);
	chatAgentSearchResultCap = $state(15);
	chatAgentReadBodyCapChars = $state(12_000);
	// Caps only the article text sent to a per-article brief, never what the loop reads.
	chatAgentBriefBodyCapChars = $state(3_000);
	// Prompt queued by an outside launcher (e.g. the takeaways icon): consumed
	// and cleared by the chat view, which sends it as the first user turn.
	pendingChatPrompt = $state<string | null>(null);

	conversationSystemPrompt = $state(CONVERSATION_SYSTEM_PROMPT_DEFAULT);
	conversationExtraUserPrompt = $state('');
	conversationTemperature = $state(CONVERSATION_SAMPLING_DEFAULTS.temperature);
	conversationMaxTokens = $state(CONVERSATION_SAMPLING_DEFAULTS.maxTokens);
	conversationTopP = $state(CONVERSATION_SAMPLING_DEFAULTS.topP);
	conversationFrequencyPenalty = $state(CONVERSATION_SAMPLING_DEFAULTS.frequencyPenalty);
	conversationPresencePenalty = $state(CONVERSATION_SAMPLING_DEFAULTS.presencePenalty);

	isRawMode = $derived(this.url?.startsWith('raw-') ?? false);

	domainUrl = $derived(
		this.url && /^https?:\/\//.test(this.url)
			? new URL(this.url).hostname.replace(/^www\./i, '')
			: this.isRawMode
				? 'raw-text'
				: null
	);

	activeProfileArticleTab = $state<'profiles' | 'articles' | 'music' | 'categories' | 'domains'>(
		'articles'
	);
	showOnlyRawArticles = $state(false);
	/** Shows only the articles that were captured but not analysed yet. */
	showOnlyImportedArticles = $state(false);
	/** Groups the articles grid into per-profile stack cells (Alt+G). */
	groupArticlesByProfile = $state(true);
	/**
	 * Only-favorites view of every `ArticleList` surface (Shift+F / the star
	 * rail toggle): the list queries pin `favorite: true` and the list itself
	 * post-filters, so search results filter too. Session-only UI state.
	 */
	onlyFavorites = $state(false);
	onlyArticlesAfter = $state(isoDateDaysAgo(30));
	categories = $state<WebStoreCategoryRecord[]>([]);
	unifiedFilter = $state('');
	/**
	 * Term typed in the page search input. Copied into `unifiedFilter` (the
	 * value that drives filtering) only when the user presses Enter.
	 */
	unifiedFilterDraft = $state('');
	rawSearchResults: RawSearchResult[] | null = $state(null);
	rawSearchLoading = $state(false);
	/** True when the active dashboard tab reports an empty result set. Drives
	 * the filters-strip auto-close in `+page.svelte`. Session-only UI state. */
	dashboardNoResults = $state(false);
	rawSearchContextChars = $state(200);
	/** Pattern the raw search last ran for (single-flight guard, REN-5). */
	rawSearchLastPattern = $state('');
	/**
	 * Base font size of every MarkdownRenderer (rem). `+layout.svelte` mirrors
	 * it onto the `--markdown-font-size` custom property, so the component's
	 * inner styles scale from the container. Tuned in Settings → Reading.
	 */
	markdownFontSize = $state(MARKDOWN_FONT_SIZE_DEFAULT);

	/** Updates the markdown base font size, clamped onto its bounds. */
	setMarkdownFontSize(value: number): void {
		const next = Number.isFinite(value) ? value : MARKDOWN_FONT_SIZE_DEFAULT;
		const clamped = Math.min(MARKDOWN_FONT_SIZE_MAX, Math.max(MARKDOWN_FONT_SIZE_MIN, next));
		this.markdownFontSize = Math.round(clamped * 100) / 100;
	}

	isYouTube = $derived(
		this.url && /^https?:\/\//.test(this.url)
			? new URL(this.url).hostname.includes('youtube.com')
			: false
	);

	ytVideoId = $derived(this.url ? new URL(this.url).searchParams.get('v') : null);

	ytThumbnailUrl = $derived(this.ytVideoId ? getYouTubeThumbnailUrl(this.ytVideoId, 'high') : '');

	primaryColorAlpha(alpha: number): string {
		const match = this.backgroundColor.match(/\d+/g);
		if (!match || match.length < 3) return `rgba(255, 255, 255, ${alpha})`;
		return `rgba(${match[0]}, ${match[1]}, ${match[2]}, ${alpha})`;
	}

	/** Enter commits the typed search term into the filter that drives the UI. */
	commitUnifiedFilter(): void {
		this.unifiedFilter = this.unifiedFilterDraft;
	}

	/** Clears both the applied search filter and the typed draft. */
	clearUnifiedFilter(): void {
		this.unifiedFilter = '';
		this.unifiedFilterDraft = '';
	}
}

export interface Message {
	id?: number;
	chatId?: number;
	sender: string;
	content: string;
	createdAt?: string;
}

export const viewState = new ViewState();

/** Minimum typed search characters before the filters panel shows and fetches
 * the profile/domain entity lists. Below it the panel renders categories only. */
export const MIN_FILTER_SEARCH_CHARS = 2;

/** Kinds of facet the article filters can hold. Keys double as state fields. */
export type ArticleFilterKind = 'profiles' | 'domains' | 'categories';

export interface ArticleFilterEntry {
	id: string;
	name: string;
}

/**
 * Global facet filters for the dashboard (ArticleFiltersPanel + EntityBar).
 * Semantics: OR within a kind, AND across kinds — mirrored by
 * `list_articles_without_profile` in Rust. Session-only: never persisted.
 */
class ArticleFiltersState {
	profiles = $state<ArticleFilterEntry[]>([]);
	domains = $state<ArticleFilterEntry[]>([]);
	categories = $state<ArticleFilterEntry[]>([]);
	/** Visibility of the filters left panel column. */
	filtersPanelVisible = $state(false);
	/** In-flight opening, shared so concurrent triggers (F hotkey + search
	 * focus + filters icon) re-warm the facet lists only once. */
	private openingPanel: Promise<void> | null = null;

	/**
	 * Shows the filters panel. When the typed draft already reaches the min
	 * search length, the profile/domain lists are pre-warmed first so the
	 * panel never shows a half-populated view. `getProfiles({ kind })` (full
	 * lists) is cached in webStore until the profiles cache is invalidated by
	 * a profile create/update/delete, so reopens resolve instantly. Below the
	 * threshold the entity sections render nothing, so the warm-up is skipped
	 * and the panel opens instantly; ArticleFiltersPanel fetches the lists
	 * itself once the threshold is crossed.
	 */
	async openFiltersPanel(): Promise<void> {
		if (this.openingPanel) return this.openingPanel;
		if (this.filtersPanelVisible) return;
		if (viewState.unifiedFilterDraft.trim().length < MIN_FILTER_SEARCH_CHARS) {
			this.filtersPanelVisible = true;
			return;
		}
		this.openingPanel = (async () => {
			try {
				await Promise.all([getProfiles({ kind: 'profile' }), getProfiles({ kind: 'domain' })]);
				this.filtersPanelVisible = true;
			} finally {
				this.openingPanel = null;
			}
		})();
		return this.openingPanel;
	}

	/** Filters icon / F hotkey: open (after list warm-up) or close the panel. */
	async toggleFiltersPanel(): Promise<void> {
		if (this.filtersPanelVisible) {
			this.filtersPanelVisible = false;
			return;
		}
		await this.openFiltersPanel();
	}

	get hasActive(): boolean {
		return this.profiles.length > 0 || this.domains.length > 0 || this.categories.length > 0;
	}

	/** Facets or search text left to clear: drives the FunnelX icon and Shift+X. */
	get hasClearable(): boolean {
		return this.hasActive || viewState.unifiedFilterDraft.trim().length > 0;
	}

	/** Click semantics: selecting an active facet entry deselects it. */

	entries(kind: ArticleFilterKind): ArticleFilterEntry[] {
		return this[kind];
	}

	ids(kind: ArticleFilterKind): string[] {
		return this[kind].map((entry) => entry.id);
	}

	has(kind: ArticleFilterKind, id: string): boolean {
		return this[kind].some((entry) => entry.id === id);
	}

	/** Click semantics: selecting an active facet entry deselects it. */
	toggle(kind: ArticleFilterKind, id: string, name: string): void {
		const list = this[kind];
		const index = list.findIndex((entry) => entry.id === id);
		if (index >= 0) {
			list.splice(index, 1);
		} else {
			list.push({ id, name });
		}
	}

	/** Single-select toggle: a new entry replaces the previous one; clicking
	 * the active entry clears the selection. */
	toggleSingle(kind: ArticleFilterKind, id: string, name: string): void {
		const list = this[kind];
		const isSame = list.length === 1 && list[0].id === id;
		list.splice(0, list.length, ...(isSame ? [] : [{ id, name }]));
	}

	/** Drops an id from every kind — used when the entity is deleted. */
	removeById(id: string): void {
		for (const kind of ['profiles', 'domains', 'categories'] as const) {
			const index = this[kind].findIndex((entry) => entry.id === id);
			if (index >= 0) this[kind].splice(index, 1);
		}
	}

	clear(): void {
		this.profiles = [];
		this.domains = [];
		this.categories = [];
	}

	/** Clears every facet plus the applied search term/draft and raw results. */
	clearAll(): void {
		this.clear();
		viewState.clearUnifiedFilter();
		viewState.rawSearchResults = null;
	}
}

export const articleFilters = new ArticleFiltersState();

class DrawersState {
	drawers = $state<Record<string, boolean>>({});

	isOpen(name: string): boolean {
		return this.drawers[name] ?? false;
	}

	open(name: string) {
		this.drawers[name] = true;
	}

	close(name: string) {
		this.drawers[name] = false;
	}

	toggle(name: string) {
		this.drawers[name] = !this.drawers[name];
	}
}

export const drawersState = new DrawersState();

/**
 * Global open state for the TTS synthesis settings modal, so the toolbar button
 * and the `,` hotkey can reach it from anywhere.
 */
class VoiceSettingsState {
	ttsOpen = $state(false);

	openTts() {
		this.ttsOpen = true;
	}

	closeTts() {
		this.ttsOpen = false;
	}

	toggleTts() {
		this.ttsOpen = !this.ttsOpen;
	}
}

export const voiceSettingsState = new VoiceSettingsState();
