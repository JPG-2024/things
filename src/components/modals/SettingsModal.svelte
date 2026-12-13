<script lang="ts">
	import Icon from '@/components/Icon.svelte';
	import Spacer from '@/components/Spacer.component.svelte';
	import DatabaseManager from '@/components/DatabaseManager.svelte';
	import GlobalShortcutSettings from '@/components/GlobalShortcutSettings.svelte';
	import Button from '@/components/inputs/Button.component.svelte';
	import Tabs from '@/components/Tabs.svelte';
	import type { AiProvider } from '@/stores/viewStore.svelte';
	import { CHAT_REASONING_EFFORT_OPTIONS, isChatReasoningEffort } from '@/stores/viewStore.svelte';
	import CheckboxField from '@/components/inputs/fields/CheckboxField.component.svelte';
	import SearchDropdownField from '@/components/inputs/fields/SearchDropdownField.component.svelte';
	import FieldsRow from '@/components/inputs/fields/FieldsRow.component.svelte';
	import NumberField from '@/components/inputs/fields/NumberField.component.svelte';
	import ColorField from '@/components/inputs/fields/ColorField.component.svelte';
	import RangeSelector from '@/components/inputs/RangeSelector.svelte';
	import TextField from '@/components/inputs/fields/TextField.component.svelte';
	import ToggleField from '@/components/inputs/fields/ToggleField.component.svelte';
	import { viewState } from '../../stores/viewStore.svelte';
	import { scrapStore } from '@/stores/scrapStore.svelte';
	import { loadingStore } from '@/stores/loadingStore.svelte';
	import { ttsState } from '@/stores/ttsStore.svelte';
	import { errorStore } from '@/stores/errorStore.svelte';
	import {
		BROWSER_SESSION_SITES,
		getBrowserSessionStatus,
		loginBrowserSession
	} from '@/lib/utils/browserSessions';
	import {
		CARD_COLUMN_MAX,
		CARD_COLUMN_MIN,
		CARD_ROW_MAX,
		CARD_ROW_MIN,
		ENTITY_GRID_COLUMNS_MAX,
		ENTITY_GRID_COLUMNS_MIN,
		MARKDOWN_FONT_SIZE_MAX,
		MARKDOWN_FONT_SIZE_MIN,
		MARKDOWN_FONT_SIZE_STEP,
		YOUTUBE_SCRAPE_LIMIT_MAX,
		YOUTUBE_SCRAPE_LIMIT_MIN,
		type CardTab
	} from '@/constants';
	import { rebuildCategoryIndex } from '@/lib/utils/categoryEmbeddings';
	import { parseCategoryIds } from '@/lib/utils/categoryIds';
	import { onMount } from 'svelte';
	import { open } from '@tauri-apps/plugin-dialog';
	import {
		ensureLlamaServers,
		listLlamaModels,
		reconcileLlamaModels,
		startLlamaServers,
		stopLlamaServers
	} from '@/lib/utils/llamaHealth';
	import type { ExternalServiceName } from '@/lib/utils/externalServicesHealth';
	import { partitionModels, type LlamaModelEntry } from '@/lib/utils/llamaModels';
	import { WINDOW_DIVISOR_LADDER } from '@/lib/utils/windowAnalysis';
	import {
		getTTSApiKey,
		setTTSApiKey,
		clearTTSApiKey,
		validateTTSApiKey
	} from '@/lib/utils/ttsAuth';
	import {
		getOpencodeApiKey,
		setOpencodeApiKey,
		clearOpencodeApiKey,
		validateOpencodeApiKey,
		listOpencodeModels
	} from '@/lib/utils/opencodeAuth';
	import { LOG_LEVEL_NAMES, LOG_MODULES, type LogLevelName } from '@/lib/utils/appLog';

	let rebuildingCategories = $state(false);
	let models = $state<LlamaModelEntry[]>([]);
	let modelsError = $state<string | null>(null);
	let loadingModels = $state(false);
	let showAllModels = $state(false);
	let restarting = $state(false);
	let starting = $state(false);
	let stopping = $state(false);
	let ttsApiKey = $state('');
	let ttsAuthStatus = $state<{ valid: boolean; error?: string } | null>(null);
	let validatingTTSKey = $state(false);
	let opencodeApiKey = $state('');
	let opencodeAuthStatus = $state<{ valid: boolean; error?: string } | null>(null);
	let validatingOpencodeKey = $state(false);
	let opencodeModels = $state<string[]>([]);
	let opencodeModelsError = $state<string | null>(null);
	let loadingOpencodeModels = $state(false);

	/** `unavailable` = no Chromium binary, so no probe can run. */
	type BrowserSessionStatus = 'checking' | 'signed-in' | 'signed-out' | 'unavailable';
	let browserSessionStatuses = $state<Record<string, BrowserSessionStatus>>({});
	let loggingInSite = $state<string | null>(null);

	/** The article runner and the scrapes share the one Chromium. */
	const browserBusy = $derived(
		loadingStore.backendEntries.some(
			(entry) => entry.module === 'capture' || entry.module === 'runner'
		)
	);

	function setBrowserSessionStatus(siteId: string, status: BrowserSessionStatus) {
		browserSessionStatuses = { ...browserSessionStatuses, [siteId]: status };
	}

	function browserSessionLabel(status: BrowserSessionStatus | undefined): string {
		switch (status) {
			case 'signed-in':
				return 'Signed in';
			case 'signed-out':
				return 'No session';
			case 'unavailable':
				return 'Chromium unavailable';
			case 'checking':
				return 'Checking…';
			default:
				return 'Not checked';
		}
	}

	async function checkBrowserSession(siteId: string) {
		setBrowserSessionStatus(siteId, 'checking');
		try {
			const signedIn = await getBrowserSessionStatus(siteId);
			setBrowserSessionStatus(siteId, signedIn ? 'signed-in' : 'signed-out');
		} catch (error) {
			setBrowserSessionStatus(siteId, 'unavailable');
			errorStore.report(error, {
				feature: 'capture',
				userMessage: 'Could not check the browser session',
				level: 'warn'
			});
		}
	}

	/** On demand: opening the section, never a poller (no Chromium just to idle). */
	function refreshBrowserSessions() {
		for (const site of BROWSER_SESSION_SITES) {
			if (!viewState.scrapBrowserUp) {
				setBrowserSessionStatus(site.id, 'unavailable');
				continue;
			}
			void checkBrowserSession(site.id);
		}
	}

	async function handleBrowserLogin(siteId: string) {
		if (loggingInSite) return;
		const site = BROWSER_SESSION_SITES.find((entry) => entry.id === siteId);
		const label = site?.name ?? siteId;
		loggingInSite = siteId;
		loadingStore.start(`session:${siteId}`, {
			source: 'backend',
			module: 'capture',
			label,
			message: 'waiting for sign-in…'
		});
		try {
			await loginBrowserSession(siteId);
			loadingStore.finish(`session:${siteId}`);
			await checkBrowserSession(siteId);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			loadingStore.fail(`session:${siteId}`, message);
			errorStore.report(error, {
				feature: 'capture',
				userMessage: `Could not sign in to ${label}`,
				level: 'warn'
			});
		} finally {
			loggingInSite = null;
		}
	}

	function toOptions(entries: LlamaModelEntry[]) {
		return entries.map((model) => ({ label: model.name, value: model.name }));
	}

	function ensureSelected(entries: LlamaModelEntry[], selected: string) {
		const options = toOptions(entries);
		if (
			selected &&
			!options.some((option) => option.value === selected) &&
			models.some((model) => model.name === selected)
		) {
			options.push({ label: selected, value: selected });
		}
		return options;
	}

	const inferenceOptions = $derived(
		ensureSelected(
			showAllModels ? models : partitionModels(models).chat,
			viewState.llamaInferenceModel
		)
	);

	const embeddingsOptions = $derived(
		ensureSelected(
			showAllModels ? models : partitionModels(models).embedding,
			viewState.llamaEmbeddingsModel
		)
	);

	/** Dot color: `up` green, `warn` amber (starting / auth required), `down` red. */
	type DotTone = 'up' | 'warn' | 'down';
	/** Status text color: `ok` green, `warn` amber, `error` red, `muted` gray. */
	type StatusTone = 'ok' | 'warn' | 'error' | 'muted';

	interface ServiceHealthRow {
		key: string;
		label: string;
		dot: DotTone;
		status: string;
		statusTone: StatusTone;
		/** Configured model file; only present for the local llama.cpp services. */
		model?: string;
	}

	const LLAMA_SERVICES = [
		{ key: 'inference', label: 'Inference service' },
		{ key: 'embeddings', label: 'Embeddings service' }
	] as const;

	const EXTERNAL_SERVICES = [
		{ key: 'chromium', label: 'Chromium (scrapers)' },
		{ key: 'tts', label: 'TTS service' },
		{ key: 'whisper', label: 'Whisper service' }
	] as const;

	function externalServiceUp(name: ExternalServiceName): boolean {
		switch (name) {
			case 'chromium':
				return viewState.scrapBrowserUp;
			case 'tts':
				return viewState.ttsServiceUp;
			case 'whisper':
				return viewState.whisperServiceUp;
		}
	}

	/**
	 * Health rows rendered at the top of the modal: HTTP flags for the dot plus
	 * `llamaServersStatus` for the port/starting/stopped detail and the error.
	 */
	const llamaHealthRows = $derived(
		LLAMA_SERVICES.map(({ key, label }): ServiceHealthRow => {
			const up = key === 'inference' ? viewState.inferenceServiceUp : viewState.embeddingsServiceUp;
			const model =
				key === 'inference' ? viewState.llamaInferenceModel : viewState.llamaEmbeddingsModel;
			const status = viewState.llamaServersStatus.find((entry) => entry.name === key);
			if (status?.error) {
				return { key, label, model, dot: 'down', status: status.error, statusTone: 'error' };
			}
			if (status?.healthy) {
				return {
					key,
					label,
					model,
					dot: 'up',
					status: `online · :${status.port}`,
					statusTone: 'ok'
				};
			}
			if (status?.running) {
				return {
					key,
					label,
					model,
					dot: 'warn',
					status: `starting… · :${status.port}`,
					statusTone: 'warn'
				};
			}
			if (status) {
				return {
					key,
					label,
					model,
					dot: 'down',
					status: `stopped · :${status.port}`,
					statusTone: 'muted'
				};
			}
			return {
				key,
				label,
				model,
				dot: up ? 'up' : 'down',
				status: up ? 'online' : 'offline',
				statusTone: up ? 'ok' : 'error'
			};
		})
	);

	const externalHealthRows = $derived(
		EXTERNAL_SERVICES.map(({ key, label }): ServiceHealthRow => {
			const up = externalServiceUp(key);
			if (key === 'tts' && up && viewState.ttsAuthRequired) {
				return { key, label, dot: 'warn', status: 'online · auth required', statusTone: 'warn' };
			}
			return {
				key,
				label,
				dot: up ? 'up' : 'down',
				status: up ? 'online' : 'offline',
				statusTone: up ? 'ok' : 'error'
			};
		})
	);

	const healthRows = $derived([...llamaHealthRows, ...externalHealthRows]);

	async function refreshModels() {
		loadingModels = true;
		modelsError = null;
		try {
			const listing = await listLlamaModels(viewState.llamaModelsDir);
			models = listing.models;
		} catch (error) {
			modelsError = error instanceof Error ? error.message : String(error);
			models = [];
		} finally {
			loadingModels = false;
		}
	}

	async function handlePickModelsDir() {
		const selected = await open({ directory: true, multiple: false });
		if (typeof selected === 'string' && selected.trim()) {
			viewState.llamaModelsDir = selected;
			await refreshModels();
		}
	}

	async function handleRestartServers() {
		if (restarting) return;
		restarting = true;
		try {
			await ensureLlamaServers(true);
		} finally {
			restarting = false;
		}
	}

	async function handleStartServers() {
		if (starting) return;
		starting = true;
		try {
			await startLlamaServers();
		} finally {
			starting = false;
		}
	}

	async function handleStopServers() {
		if (stopping) return;
		stopping = true;
		try {
			await stopLlamaServers();
		} finally {
			stopping = false;
		}
	}

	// Enabling auto-start starts the servers right away; disabling only affects the
	// next app launch and never stops servers that are already running.
	function handleAutoStartChange(checked: boolean) {
		if (checked) void startLlamaServers();
	}

	onMount(() => {
		void reconcileLlamaModels().then(() => refreshModels());
		void getTTSApiKey().then((key) => {
			if (key) ttsApiKey = key;
		});
		void getOpencodeApiKey().then((key) => {
			if (key) opencodeApiKey = key;
		});
		void refreshOpencodeModels();
		refreshBrowserSessions();
	});

	async function handleRebuildCategoryIndex() {
		if (rebuildingCategories) return;
		rebuildingCategories = true;
		try {
			await rebuildCategoryIndex();
		} catch (error) {
			errorStore.report(error, {
				feature: 'inference',
				userMessage: 'Failed to rebuild the category exemplar index'
			});
		} finally {
			rebuildingCategories = false;
		}
	}

	async function handleSaveTTSKey() {
		const key = ttsApiKey.trim();
		if (key) {
			await setTTSApiKey(key);
		} else {
			await clearTTSApiKey();
		}
		ttsAuthStatus = null;
		viewState.ttsAuthRequired = !key;
		if (key) {
			// The boot loaders bailed out on the pre-key 401 (or hold a list
			// fetched with the previous key), so refill from the fresh key.
			void ttsState.initVoiceProfiles(true);
		}
	}

	async function handleValidateKey() {
		validatingTTSKey = true;
		ttsAuthStatus = await validateTTSApiKey(ttsApiKey.trim() || undefined);
		validatingTTSKey = false;
	}

	const providerOptions = [
		{ label: 'Llama', value: 'llama' },
		{ label: 'OpenRouter', value: 'openrouter' },
		{ label: 'OpenCode Go', value: 'opencode' }
	];

	const opencodeModelOptions = $derived.by(() => {
		const options = opencodeModels.map((id) => ({ label: id, value: id }));
		const selected = viewState.opencodeModel;
		if (selected && !options.some((option) => option.value === selected)) {
			options.push({ label: selected, value: selected });
		}
		return options;
	});

	async function refreshOpencodeModels() {
		loadingOpencodeModels = true;
		opencodeModelsError = null;
		try {
			const listing = await listOpencodeModels();
			opencodeModels = listing.models;
		} catch (error) {
			opencodeModelsError = error instanceof Error ? error.message : String(error);
			opencodeModels = [];
		} finally {
			loadingOpencodeModels = false;
		}
	}

	async function handleSaveOpencodeKey() {
		const key = opencodeApiKey.trim();
		if (key) {
			await setOpencodeApiKey(key);
		} else {
			await clearOpencodeApiKey();
		}
		opencodeAuthStatus = null;
		// The model list is fetched with the saved key, so refill it after a
		// key change.
		void refreshOpencodeModels();
	}

	async function handleValidateOpencodeKey() {
		validatingOpencodeKey = true;
		opencodeAuthStatus = await validateOpencodeApiKey(opencodeApiKey.trim() || undefined);
		validatingOpencodeKey = false;
	}

	const windowLevelOptions = WINDOW_DIVISOR_LADDER.map((divisor, index) => ({
		label: `÷${divisor}`,
		value: String(index)
	}));

	// The raw text of the field: the store keeps the parsed list, but the
	// input needs the text the user is typing (a trailing comma included).
	let embeddingFieldsText = $state(viewState.embeddingFields.join(', '));

	function handleEmbeddingFields(value: string): void {
		embeddingFieldsText = value;
		viewState.embeddingFields = value
			.split(',')
			.map((field) => field.trim())
			.filter(Boolean);
	}

	// Same raw-text pattern as the embedding fields: keep what the user typed
	// (a trailing comma included) while the store holds the parsed id list.
	let autoAnalysisExcludedText = $state(viewState.autoAnalysisExcludedCategoryIds.join(', '));

	function handleAutoAnalysisExcluded(value: string): void {
		autoAnalysisExcludedText = value;
		viewState.autoAnalysisExcludedCategoryIds = parseCategoryIds(value);
	}

	function rgbToHex(rgb: string): string {
		const match = rgb.match(/\d+/g);
		if (!match || match.length < 3) return '#fae4c0';
		const r = parseInt(match[0]);
		const g = parseInt(match[1]);
		const b = parseInt(match[2]);
		return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
	}

	function hexToRgb(hex: string): string {
		const r = parseInt(hex.slice(1, 3), 16);
		const g = parseInt(hex.slice(3, 5), 16);
		const b = parseInt(hex.slice(5, 7), 16);
		return `rgb(${r}, ${g}, ${b})`;
	}

	const languageOptions = [
		{ label: 'Spanish', value: 'es' },
		{ label: 'English', value: 'en' },
		{ label: 'French', value: 'fr' },
		{ label: 'German', value: 'de' },
		{ label: 'Portuguese', value: 'pt' },
		{ label: 'Italian', value: 'it' },
		{ label: 'Japanese', value: 'ja' }
	];

	const AI_PROVIDER_TABS = [
		{ id: 'llama', label: 'Llama (local)', icon: 'Cpu' },
		{ id: 'openrouter', label: 'OpenRouter', icon: 'Route' },
		{ id: 'opencode', label: 'OpenCode Go', icon: 'Terminal' }
	];
</script>

<div class="drawer-inner">
	<h2>
		<Icon name="SlidersHorizontal" size={30} color={viewState.primaryColor} />
		Settings
	</h2>
	<SearchDropdownField
		capitalize={false}
		label="Language"
		options={languageOptions}
		tooltip="Language used for generated text and labels."
		bind:value={viewState.language}
	/>

	<Spacer title="Interface" icon="Palette">
		<div class="inference-section">
			<ToggleField
				label="Glow effects"
				tooltip="Enable the glow on icons, borders and highlights."
				bind:checked={viewState.glowEnabled}
			/>
			<FieldsRow columns={2}>
				<ColorField
					label="Primary color"
					tooltip="Accent color used for highlights, icons and focus states."
					value={rgbToHex(viewState.primaryColor)}
					onChange={(hex) => (viewState.primaryColor = hexToRgb(hex))}
				/>
				<ColorField
					label="Background color"
					tooltip="Base background color of the app."
					value={rgbToHex(viewState.backgroundColor)}
					onChange={(hex) => (viewState.backgroundColor = hexToRgb(hex))}
				/>
			</FieldsRow>
		</div>
	</Spacer>

	<Spacer title="AI Provider" icon="Cloud" opened>
		<div class="inference-section">
			<!-- 			<SearchDropdownField
				label="AI Provider"
				options={providerOptions}
				tooltip="Where inference requests are sent."
				bind:value={viewState.aiProvider}
			/> -->

			<Tabs
				tabs={AI_PROVIDER_TABS}
				activeTab={viewState.aiProvider}
				onTabChange={(id) => (viewState.aiProvider = id as AiProvider)}
				iconOnly
				iconSize={18}
			/>

			{#if viewState.aiProvider === 'openrouter'}
				<TextField
					label="AI URL"
					tooltip="Base URL of the OpenAI-compatible endpoint."
					bind:value={viewState.aiUrl}
				/>
				<TextField label="AI Model" bind:value={viewState.aiModel} />
			{:else if viewState.aiProvider === 'opencode'}
				<TextField
					label="API Key"
					type="password"
					placeholder="oc_sk_..."
					bind:value={opencodeApiKey}
					tooltip="Personal or service account key from the OpenCode Console (Account › Personal API keys). Stored in the local settings file."
				>
					{#snippet suffix()}
						<Button
							onClick={handleValidateOpencodeKey}
							disabled={validatingOpencodeKey || !opencodeApiKey}
						>
							{validatingOpencodeKey ? 'Validating...' : 'Validate'}
						</Button>
					{/snippet}
				</TextField>
				{#if opencodeAuthStatus}
					<p
						class="auth-status"
						class:success={opencodeAuthStatus.valid}
						class:error={!opencodeAuthStatus.valid}
					>
						{opencodeAuthStatus.valid ? '✓ API key is valid' : `✗ ${opencodeAuthStatus.error}`}
					</p>
				{/if}
				<div class="server-actions">
					<Button onClick={handleSaveOpencodeKey} icon="Save">Save</Button>
				</div>
				<SearchDropdownField
					capitalize={false}
					label="Model"
					bind:value={viewState.opencodeModel}
					options={opencodeModelOptions}
					placeholder={loadingOpencodeModels ? 'Loading…' : 'Select a model'}
					tooltip="Model ids from https://opencode.ai/inference/v1/models. Free (-free) models return 403 outside OpenCode; claude-*/gemini-*/gpt-* use other API families and fail through chat/completions."
				/>
				{#if opencodeModelsError}
					<p class="error-text">{opencodeModelsError}</p>
				{/if}
				<p class="helper-text">
					Inference only (chat completions). Embeddings keep running on the local llama.cpp server.
				</p>
			{/if}
		</div>
	</Spacer>
	<Spacer title="Llama.cpp" icon="Cpu" defaultOpen={false}>
		<div class="inference-section">
			<section class="services-block" aria-label="Service health">
				<span class="services-title">Services</span>
				<ul class="services-list">
					{#each healthRows as row (row.key)}
						<li class="service-row">
							<span class="health-dot" class:up={row.dot === 'up'} class:warn={row.dot === 'warn'}
							></span>
							<div class="service-main">
								<span class="service-label">{row.label}</span>
								{#if row.model !== undefined}
									<span
										class="service-model"
										class:empty={!row.model}
										title={row.model || 'No model selected'}
									>
										{row.model || 'no model selected'}
									</span>
								{/if}
							</div>
							<span
								class="service-status"
								class:ok={row.statusTone === 'ok'}
								class:warn={row.statusTone === 'warn'}
								class:error={row.statusTone === 'error'}
							>
								{row.status}
							</span>
						</li>
					{/each}
				</ul>
			</section>
			<ToggleField
				label="Launch servers automatically"
				tooltip="Start the local llama.cpp servers when the app opens."
				bind:checked={viewState.llamaAutoStart}
				onChange={handleAutoStartChange}
			/>
			<TextField
				label="Models directory"
				placeholder="~/Downloads/models"
				bind:value={viewState.llamaModelsDir}
				onBlur={() => void refreshModels()}
			>
				{#snippet suffix()}
					<Button onClick={() => void handlePickModelsDir()} icon="FolderOpen">Browse</Button>
				{/snippet}
			</TextField>
			<FieldsRow columns={2}>
				<SearchDropdownField
					capitalize={false}
					label="Inference model"
					bind:value={viewState.llamaInferenceModel}
					options={inferenceOptions}
					placeholder={loadingModels ? 'Loading…' : 'Select a model'}
				/>
				<SearchDropdownField
					capitalize={false}
					label="Embeddings model"
					bind:value={viewState.llamaEmbeddingsModel}
					options={embeddingsOptions}
					placeholder={loadingModels ? 'Loading…' : 'Select a model'}
				/>
			</FieldsRow>
			<FieldsRow columns={2}>
				<NumberField
					label="Inference port"
					min={1024}
					max={65535}
					bind:value={viewState.llamaInferencePort}
				/>
				<NumberField
					label="Embeddings port"
					min={1024}
					max={65535}
					bind:value={viewState.llamaEmbeddingsPort}
				/>
			</FieldsRow>
			<FieldsRow columns={2}>
				<NumberField
					label="Inference context"
					min={512}
					max={131072}
					tooltip="Maximum context in tokens. Smaller values use less KV-cache RAM, but prompts longer than this get truncated. Applies after restarting the servers."
					bind:value={viewState.llamaInferenceCtxSize}
				/>
				<NumberField
					label="Prompt cache (MB)"
					min={0}
					max={65536}
					tooltip="RAM reserved to reuse already processed prompts (0 disables it). Lower values use less RAM but repeated long prompts get re-processed. Applies after restarting the servers."
					bind:value={viewState.llamaCacheRamMb}
				/>
			</FieldsRow>
			<ToggleField
				label="Reasoning"
				tooltip="Pass --reasoning on/off to the inference server. Turning it off disables model thinking; applies after restarting the servers."
				bind:checked={viewState.llamaReasoning}
			/>
			<CheckboxField label="Show all models" bind:checked={showAllModels} />
			{#if modelsError}
				<p class="error-text">{modelsError}</p>
			{/if}
			<div class="server-actions">
				<Button
					onClick={() => void handleStartServers()}
					disabled={starting || stopping || restarting}
					icon="Play"
				>
					{starting ? 'Starting…' : 'Start'}
				</Button>
				<Button
					onClick={() => void handleStopServers()}
					disabled={starting || stopping || restarting}
					icon="Square"
				>
					{stopping ? 'Stopping…' : 'Stop'}
				</Button>
				<Button
					onClick={() => void handleRestartServers()}
					disabled={starting || stopping || restarting}
					icon="RefreshCw"
				>
					{restarting ? 'Restarting…' : 'Restart servers'}
				</Button>
			</div>
		</div>
	</Spacer>
	<Spacer title="Databases" icon="Database">
		<div class="inference-section">
			<DatabaseManager />
		</div>
	</Spacer>
	<Spacer title="Analysis" icon="ScanSearch">
		<div class="inference-section">
			<SearchDropdownField
				capitalize={false}
				label="Window level"
				options={windowLevelOptions}
				tooltip="How many windows the article is split into (÷1, ÷2, ÷4, ÷8, ÷16). One LLM call per window. Applies to raw text and YouTube videos; web articles split by markdown headings."
				value={String(viewState.windowLevel)}
				onChange={(v) => (viewState.windowLevel = Number(v))}
			/>
			<TextField
				label="Exclude auto analysis"
				placeholder="e.g. 1, 2, 34"
				tooltip="Comma-separated category ids. An article whose profile carries any of them is captured without running the LLM pipeline (body and card are still saved). The analysis rerun always works."
				value={autoAnalysisExcludedText}
				onChange={handleAutoAnalysisExcluded}
			/>
			<CheckboxField
				label="Focus window on capture hotkey"
				tooltip="Bring the app window to the front when the OS-global capture shortcut stores links. The shortcut still captures when this is off."
				bind:checked={viewState.captureHotkeyFocusWindow}
			/>
		</div>
	</Spacer>
	<Spacer title="Embeddings" icon="FileDigit">
		<div class="inference-section">
			<TextField
				label="Embedding fields"
				tooltip="Comma-separated list of analysis fields to index. Each field is embedded in its own LanceDB table, named after the field."
				value={embeddingFieldsText}
				onChange={handleEmbeddingFields}
			/>
			<CheckboxField
				label="Store chunk text"
				tooltip="Store the embedded text next to each vector so search results can show it without reading the raw content."
				bind:checked={viewState.embeddingStoreChunkText}
			/>
		</div>
	</Spacer>
	<Spacer title="Chat context" icon="FileDigit">
		<div class="inference-section">
			<FieldsRow columns={2}>
				<CheckboxField
					label="Search embeddings"
					tooltip="Retrieve chunks from the embedding tables and use them as context for chat answers."
					bind:checked={viewState.chatSearchEnabled}
				/>
				<TextField
					label="Embedding tables"
					tooltip="Comma-separated LanceDB tables (task ids) the chat searches. A table that was never indexed is skipped."
					bind:value={viewState.chatSearchTables}
				/>
			</FieldsRow>
			<FieldsRow columns={2}>
				<NumberField
					label="Max sources"
					min={1}
					max={20}
					tooltip="How many retrieved chunks (grouped into source articles) a chat answer may show."
					bind:value={viewState.chatSearchMaxResults}
				/>
				<NumberField
					label="Max distance"
					min={0}
					max={2}
					step={0.05}
					integer={false}
					precision={2}
					tooltip="L2 distance cutoff for retrieved chunks. Lower = stricter (only very similar chunks)."
					bind:value={viewState.chatSearchMaxDistance}
				/>
			</FieldsRow>
			<CheckboxField
				label="Scope to current view"
				tooltip="While an article, profile or category is open, retrieve context only from it. Off = always search the whole library."
				checked={viewState.chatSearchScope === 'view'}
				onChange={(checked) => (viewState.chatSearchScope = checked ? 'view' : 'library')}
			/>
			<CheckboxField
				label="Agent loop (search article bodies)"
				tooltip="Let the chat call search and read tools on captured articles before answering. With llama-server, start it with --jinja for native tool calls."
				bind:checked={viewState.chatAgentEnabled}
			/>
			<CheckboxField
				label="Force a tool call"
				tooltip="Sets tool_choice to 'required': the model must call a tool before answering. Off = 'auto'."
				checked={viewState.chatToolChoice === 'required'}
				onChange={(checked) => (viewState.chatToolChoice = checked ? 'required' : 'auto')}
			/>
			<FieldsRow columns={2}>
				<NumberField
					label="Match context (chars)"
					min={20}
					max={500}
					tooltip="Raw-content characters kept on each side of a search match before the snippet is assembled."
					bind:value={viewState.chatAgentSearchContextChars}
				/>
				<NumberField
					label="Snippet cap (chars)"
					min={100}
					max={2000}
					tooltip="Total length cap of one search snippet or read preview; the match itself is never cut."
					bind:value={viewState.chatAgentSnippetCapChars}
				/>
			</FieldsRow>
			<FieldsRow columns={2}>
				<NumberField
					label="Search results cap"
					min={1}
					max={50}
					tooltip="How many articles one search_raw_content call may list."
					bind:value={viewState.chatAgentSearchResultCap}
				/>
				<NumberField
					label="Links result cap"
					min={1}
					max={100}
					tooltip="How many links one extract_web_links call may list."
					bind:value={viewState.chatAgentLinksResultCap}
				/>
			</FieldsRow>
			<FieldsRow columns={2}>
				<NumberField
					label="Read body cap (chars)"
					min={1000}
					max={50000}
					tooltip="Body characters one read_raw_content or read_web_page call may return before it is truncated."
					bind:value={viewState.chatAgentReadBodyCapChars}
				/>
				<NumberField
					label="Brief body cap (chars)"
					min={300}
					max={50000}
					tooltip="Article characters sent to the short per-article brief under each source. The chat keeps reading up to 'Read body cap'."
					bind:value={viewState.chatAgentBriefBodyCapChars}
				/>
			</FieldsRow>
			<FieldsRow columns={2}>
				<SearchDropdownField
					label="Agent loop reasoning"
					capitalize={false}
					tooltip="Reasoning effort for the tool-deciding calls."
					value={viewState.chatAgentIterationEffort}
					options={CHAT_REASONING_EFFORT_OPTIONS}
					onChange={(value) => {
						if (isChatReasoningEffort(value)) viewState.chatAgentIterationEffort = value;
					}}
				/>
				<SearchDropdownField
					label="Brief reasoning"
					capitalize={false}
					tooltip="Reasoning effort for the short per-article answers. Their thinking is shown in the chat's reasoning panel."
					value={viewState.chatAgentBriefEffort}
					options={CHAT_REASONING_EFFORT_OPTIONS}
					onChange={(value) => {
						if (isChatReasoningEffort(value)) viewState.chatAgentBriefEffort = value;
					}}
				/>
			</FieldsRow>
			<FieldsRow columns={2}>
				<NumberField
					label="Max agent iterations"
					min={1}
					max={20}
					tooltip="Upper bound of tool-call iterations in one chat turn."
					bind:value={viewState.chatAgentMaxIterations}
				/>
				<NumberField
					label="Min tool calls per turn"
					min={0}
					max={10}
					tooltip="Distinct successful tool calls required before an answer is accepted. Repeats of the same call do not count. 0 = off."
					bind:value={viewState.chatAgentMinToolCalls}
				/>
			</FieldsRow>
		</div>
	</Spacer>
	<Spacer title="Category classification" icon="Tags">
		<div class="inference-section">
			<FieldsRow columns={3}>
				<NumberField
					label="Top categories"
					min={1}
					max={10}
					tooltip="How many categories are considered when classifying an article."
					bind:value={viewState.categoryTopN}
				/>
				<NumberField
					label="Min similarity"
					min={0}
					max={1}
					step={0.05}
					integer={false}
					precision={2}
					tooltip="Minimum cosine similarity between the article and a category's fed examples required to assign it."
					bind:value={viewState.categoryMinSimilarity}
				/>
				<NumberField
					label="Min margin"
					min={0}
					max={1}
					step={0.01}
					integer={false}
					precision={2}
					tooltip="Minimum gap between the best and second category. Below it the result is ambiguous and nothing is assigned."
					bind:value={viewState.categoryMargin}
				/>
			</FieldsRow>
			<Button onClick={handleRebuildCategoryIndex} disabled={rebuildingCategories} icon="RefreshCw">
				{rebuildingCategories ? 'Rebuilding…' : 'Rebuild category index'}
			</Button>
		</div>
	</Spacer>
	<Spacer title="Media" icon="Image">
		<div class="inference-section">
			<NumberField
				label="Thumbnail Reduction"
				min={1}
				max={8}
				tooltip="Downscale factor applied to generated thumbnails."
				bind:value={viewState.thumbnailReductionMagnitud}
			/>
		</div>
	</Spacer>
	<Spacer title="Reading" icon="Type">
		<div class="inference-section">
			<RangeSelector
				id="markdown-font-size"
				label="Markdown font size"
				min={MARKDOWN_FONT_SIZE_MIN}
				max={MARKDOWN_FONT_SIZE_MAX}
				step={MARKDOWN_FONT_SIZE_STEP}
				format={(v) => `${v.toFixed(2)} rem`}
				value={viewState.markdownFontSize}
				onChange={(v) => viewState.setMarkdownFontSize(v)}
			/>
			<p class="helper-text">
				Applies to every rendered markdown block: article windows, summaries, chat and the
				full-content modal.
			</p>
		</div>
	</Spacer>
	<Spacer title="Global shortcut" icon="Keyboard">
		<div class="inference-section">
			<GlobalShortcutSettings />
		</div>
	</Spacer>
	<Spacer title="Cards" icon="LayoutGrid">
		<div class="inference-section">
			{#snippet cardLayoutFields(tab: CardTab, title: string)}
				<div class="card-layout-group">
					<span class="card-layout-title">{title}</span>
					<FieldsRow columns={2}>
						<NumberField
							label="Columnas"
							min={CARD_COLUMN_MIN}
							max={CARD_COLUMN_MAX}
							value={viewState.cardLayout[tab].columns}
							onCommit={(value) => viewState.setCardLayout(tab, { columns: value })}
						/>
						<NumberField
							label="Filas"
							min={CARD_ROW_MIN}
							max={CARD_ROW_MAX}
							value={viewState.cardLayout[tab].rows}
							onCommit={(value) => viewState.setCardLayout(tab, { rows: value })}
						/>
					</FieldsRow>
					<p class="cards-helper">
						{viewState.cardLayout[tab].columns} columnas × {viewState.cardLayout[tab].rows} filas = {viewState
							.cardLayout[tab].columns * viewState.cardLayout[tab].rows} artículos por card
					</p>
				</div>
			{/snippet}
			{@render cardLayoutFields('profiles', 'Profiles')}
			{@render cardLayoutFields('domains', 'Domains')}
			{@render cardLayoutFields('categories', 'Categories')}
			<div class="card-layout-group">
				<span class="card-layout-title">Grid</span>
				<FieldsRow columns={2}>
					<NumberField
						label="Columnas estrechas"
						min={ENTITY_GRID_COLUMNS_MIN}
						max={ENTITY_GRID_COLUMNS_MAX}
						tooltip="Columnas del grid por debajo del ancho de ruptura (800px)."
						value={viewState.gridColumnsNarrow}
						onCommit={(value) => viewState.setGridColumnCount('narrow', value)}
					/>
					<NumberField
						label="Columnas anchas"
						min={ENTITY_GRID_COLUMNS_MIN}
						max={ENTITY_GRID_COLUMNS_MAX}
						tooltip="Columnas del grid a partir del ancho de ruptura (800px)."
						value={viewState.gridColumnsWide}
						onCommit={(value) => viewState.setGridColumnCount('wide', value)}
					/>
				</FieldsRow>
				<ToggleField
					label="Snap de filas"
					tooltip="Alinea la fila superior del grid con el borde superior del panel al hacer scroll."
					bind:checked={viewState.gridSnapEnabled}
				/>
			</div>
		</div>
	</Spacer>
	<Spacer title="Scraping" icon="Globe">
		<div class="inference-section">
			<NumberField
				label="Max Videos"
				min={1}
				max={50}
				tooltip="Most missing videos captured per profile refresh."
				bind:value={scrapStore.maxVideos}
			/>
			<NumberField
				label="Scroll Limit"
				min={YOUTUBE_SCRAPE_LIMIT_MIN}
				max={YOUTUBE_SCRAPE_LIMIT_MAX}
				tooltip="Unique videos scanned per channel refresh when scrolling (1–1500). Only the refresh buttons scroll."
				bind:value={scrapStore.scrollLimit}
			/>
			<TextField
				label="Chromium path"
				placeholder="Auto-detect"
				tooltip="Binary used by the embedded scrapers (YouTube channels and web articles). Leave empty to auto-detect Chromium/Chrome from the system."
				bind:value={scrapStore.chromiumPath}
			/>
			<div class="services-block">
				<span class="services-title">Browser sessions</span>
				<p class="helper-text">
					Sign in once in the visible window; the shared profile keeps the session for the scrapers
					(history, liked videos, watch later, private pages).
				</p>
				{#each BROWSER_SESSION_SITES as site (site.id)}
					{@const status = browserSessionStatuses[site.id]}
					<div class="service-row">
						<div class="service-main">
							<span class="service-label">{site.name}</span>
							<span
								class="session-status"
								class:ok={status === 'signed-in'}
								class:warn={status === 'checking'}
							>
								{browserSessionLabel(status)}
							</span>
						</div>
						<Button
							onClick={() => handleBrowserLogin(site.id)}
							disabled={loggingInSite !== null ||
								browserBusy ||
								status === 'checking' ||
								!viewState.scrapBrowserUp}
						>
							{loggingInSite === site.id ? 'Waiting…' : 'Log in'}
						</Button>
					</div>
				{/each}
			</div>
		</div>
	</Spacer>
	{#if import.meta.env.DEV}
		<Spacer title="Logging" icon="ScrollText" defaultOpen={false}>
			<div class="inference-section">
				<SearchDropdownField
					label="Log level"
					options={LOG_LEVEL_NAMES.map((level) => ({ label: level, value: level }))}
					value={viewState.logLevel}
					onChange={(value) => (viewState.logLevel = value as LogLevelName)}
					tooltip="Verbosity of the durable log (stdout + app_data_dir()/logs in dev). The loading float is live state and is never affected."
				/>
				<FieldsRow columns={3}>
					{#each LOG_MODULES as module (module)}
						<ToggleField
							label={module}
							tooltip="Silence this module in the durable log. Errors still reach the error center."
							bind:checked={viewState.logModules[module]}
						/>
					{/each}
				</FieldsRow>
				<p class="helper-text">
					Dev only. Level and module toggles apply to both the webview (appLog wrapper) and the Rust
					backend (log macros + fern filter). The log file lives in app_data_dir()/logs.
				</p>
			</div>
		</Spacer>
	{/if}
	<Spacer title="TTS Authentication" icon="Key" defaultOpen={false}>
		<div class="inference-section">
			<TextField
				label="API Key"
				type="password"
				placeholder="sk-..."
				bind:value={ttsApiKey}
				tooltip="API key for the TTS service. Stored in the local settings file."
			>
				{#snippet suffix()}
					<Button onClick={handleValidateKey} disabled={validatingTTSKey || !ttsApiKey}>
						{validatingTTSKey ? 'Validating...' : 'Validate'}
					</Button>
				{/snippet}
			</TextField>
			{#if ttsAuthStatus}
				<p
					class="auth-status"
					class:success={ttsAuthStatus.valid}
					class:error={!ttsAuthStatus.valid}
				>
					{ttsAuthStatus.valid ? '✓ API key is valid' : `✗ ${ttsAuthStatus.error}`}
				</p>
			{/if}
			<div class="server-actions">
				<Button onClick={handleSaveTTSKey} icon="Save">Save</Button>
			</div>
			<p class="helper-text">API key for the TTS service. Stored in the local settings file.</p>
		</div>
	</Spacer>
</div>

<style>
	.drawer-inner {
		display: flex;
		flex-direction: column;
		gap: 2rem;
		padding: 3rem 1.5rem;
		width: 100%;
	}

	h2 {
		font-family: var(--font-secondary);
		margin: 0 0 0.5rem 0;
		font-size: 1.1rem;
		color: var(--primary-color);
		display: flex;
		gap: 1rem;
		align-items: center;
	}

	.inference-section {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		padding: 1rem;
		background: rgba(255, 255, 255, 0.05);
		border-radius: var(--radius-md);
	}

	.services-block {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding-bottom: 0.85rem;
		border-bottom: 1px solid rgba(255, 255, 255, 0.08);
	}

	.services-title {
		font-size: 0.8rem;
		font-weight: 600;
		color: rgba(255, 255, 255, 0.7);
	}

	.services-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}

	.service-row {
		display: flex;
		align-items: flex-start;
		gap: 0.6rem;
	}

	.health-dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		margin-top: 0.3rem;
		flex-shrink: 0;
		background: rgb(255, 140, 109);
		transition: background 0.2s;
	}

	.health-dot.up {
		background: rgb(120, 220, 140);
		box-shadow: 0 0 6px rgb(120, 220, 140);
	}

	.health-dot.warn {
		background: rgb(255, 200, 100);
		box-shadow: 0 0 6px rgb(255, 200, 100);
	}

	.service-main {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		flex: 1;
		min-width: 0;
	}

	.service-label {
		font-size: 0.85rem;
		color: rgba(255, 255, 255, 0.85);
	}

	.service-model {
		font-size: 0.72rem;
		color: rgba(255, 255, 255, 0.45);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.service-model.empty {
		color: rgb(255, 200, 100);
		font-style: italic;
	}

	.service-status {
		flex-shrink: 0;
		max-width: 55%;
		font-size: 0.8rem;
		text-align: right;
		word-break: break-word;
		color: rgba(255, 255, 255, 0.6);
	}

	.service-status.ok {
		color: rgb(140, 220, 160);
	}

	.service-status.warn {
		color: rgb(255, 200, 100);
	}

	.service-status.error {
		color: rgb(255, 140, 109);
	}

	.card-layout-group {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}

	.card-layout-title {
		font-size: 0.8rem;
		font-weight: 600;
		color: rgba(255, 255, 255, 0.7);
	}

	.cards-helper {
		margin: 0;
		font-size: 0.72rem;
		color: rgba(255, 255, 255, 0.45);
	}

	.error-text {
		margin: 0;
		font-size: 0.8rem;
		color: rgb(255, 140, 109);
		word-break: break-word;
	}

	.server-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.auth-status {
		margin: 0;
		font-size: 0.85rem;
		padding: 0.5rem;
		border-radius: 0.375rem;
		word-break: break-word;
	}

	.session-status {
		font-size: 0.75rem;
		color: rgba(255, 255, 255, 0.5);
	}

	.session-status.ok {
		color: rgb(140, 220, 160);
	}

	.session-status.warn {
		color: rgb(255, 200, 100);
	}

	.auth-status.success {
		color: rgb(140, 220, 160);
		background: rgba(140, 220, 160, 0.1);
	}

	.auth-status.error {
		color: rgb(255, 140, 109);
		background: rgba(255, 140, 109, 0.1);
	}

	.helper-text {
		margin: 0;
		font-size: 0.75rem;
		color: rgba(255, 255, 255, 0.5);
	}
</style>
