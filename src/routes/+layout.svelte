<script lang="ts">
	import {
		viewState,
		drawersState,
		voiceSettingsState,
		articleFilters
	} from '@/stores/viewStore.svelte';
	import { onMount } from 'svelte';
	import { invoke } from '@tauri-apps/api/core';
	import { listen } from '@tauri-apps/api/event';

	import { afterNavigate, goto } from '$app/navigation';
	import TTSPlayer from '@/components/TTSPlayer/TTSPlayer.svelte';
	import FloatingYouTubePlayer from '@/components/youtube/FloatingYouTubePlayer.svelte';
	import ConversationMode from '@/components/ConversationMode.svelte';
	import ConversationSettings from '@/components/ConversationSettings.svelte';
	import ChatInputBar from '@/components/ChatInputBar.svelte';
	import { ttsState } from '@/stores/ttsStore.svelte';
	import { startSettingsPersistence } from '@/stores/settingsStore.svelte';
	import { startPromptsPersistence } from '@/stores/promptStore.svelte';
	import { generateTTSfromArticleURL } from '@/lib/utils/tts';
	import { ensureAudioContext } from '@/lib/audioContextManager';
	import { hashText } from '@/lib/utils/ttsTargets';
	import { installTargetPointerTracking } from '@/lib/utils/ttsTargetTracker';

	import SettingsModal from '@/components/modals/SettingsModal.svelte';
	import ErrorLogModal from '@/components/modals/ErrorLogModal.svelte';
	import ErrorCenter from '@/components/ErrorCenter.svelte';
	import LoadingStatus from '@/components/LoadingStatus.svelte';
	import DownloadModal from '@/components/DownloadModal.svelte';
	import Drawer from '@/components/Drawer.svelte';
	import Modal from '@/components/Modal.svelte';
	import { errorStore } from '@/stores/errorStore.svelte';
	import { createHotkey } from '@tanstack/svelte-hotkeys';
	import {
		GLOBAL_CLIPBOARD_TRIGGER_EVENT,
		GLOBAL_CLIPBOARD_TRIGGER_LABEL,
		GLOBAL_CAPTURE_ONLY_TRIGGER_EVENT,
		captureClipboardLinks,
		extractDroppedText,
		handleClipboardContent,
		readClipboardAndHandle
	} from '@/lib/utils/clipboard';
	import { globalShortcutStore } from '@/stores/globalShortcutStore.svelte';
	import Button from '@/components/inputs/Button.component.svelte';
	import { selectedArticlesStore } from '@/stores/selectedArticlesStore.svelte';
	import { createHistoryHotkeys, recordNavigation } from '@/stores/navigationHistory.svelte';
	import { chatState } from '@/stores/chatStore.svelte';
	import { resolveChatScope } from '@/lib/utils/chatScope';
	import { page } from '$app/state';
	import { attachConsole } from '@tauri-apps/plugin-log';

	let { children } = $props();

	let flashy = $state(false);
	let mainElement: HTMLElement | undefined = $state();
	let conversationMode = $state(false);

	// Floating chat composer, summoned with Space outside the chat route. The
	// draft lives on the chat slot, so dismissing never throws it away.
	const composerSlotId = 'default';
	const composerScope = $derived(resolveChatScope(page.route.id, page.params));
	const composerSlot = $derived(chatState.slots.get(composerSlotId));
	const composerOpen = $derived(chatState.composerOpenFor !== null);
	let composerReturnFocus: HTMLElement | null = null;

	function openComposer(): void {
		if (document.activeElement instanceof HTMLElement) composerReturnFocus = document.activeElement;
		// Create the slot outside the render pass: the bar reads it reactively.
		chatState.getSlot(composerSlotId);
		chatState.openComposer(composerSlotId);
	}

	function closeComposer(): void {
		chatState.closeComposer();
		const target = composerReturnFocus;
		composerReturnFocus = null;
		if (target?.isConnected) target.focus();
	}

	function toggleComposer(): void {
		if (composerOpen) closeComposer();
		else openComposer();
	}

	function sendFromComposer(): void {
		if (!chatState.sendFromComposer(composerSlotId, composerScope)) return;
		void goto(`/chat/${composerSlotId}`);
	}

	function clearComposerDraft(): void {
		chatState.clearDraft(composerSlotId);
	}

	// First-run offer for the OS-global clipboard shortcut. It is only shown
	// when the shortcut is not already bound, and registration waits for a user
	// gesture so the desktop dialog never appears on its own.
	let shortcutPromptVisible = $state(false);
	// True when the shortcut was previously set up but is no longer bound (the
	// user removed it in the desktop settings), so the banner re-offers it.
	let shortcutReoffer = $state(false);

	async function enableShortcut(): Promise<void> {
		if (await globalShortcutStore.register()) {
			shortcutPromptVisible = false;
		}
	}

	function dismissShortcutPrompt(): void {
		shortcutPromptVisible = false;
	}

	/**
	 * Reuses an existing binding silently; otherwise offers to bind it. Never
	 * calls the binding path on its own, so the desktop dialog is user-driven.
	 */
	async function initGlobalShortcut(): Promise<void> {
		const clipboardBound = await globalShortcutStore.probe();
		// One portal session carries both bindings: the probe above populates
		// both triggers on the Rust side, this mirrors the capture one here.
		await globalShortcutStore.probeCapture();
		if (clipboardBound) return;

		// Unsupported platform/portal: stay quiet instead of offering a shortcut
		// that can never be registered on this system.
		if (!globalShortcutStore.supported) return;

		// The user already opted in but the probe found no binding. Re-bind
		// silently; the desktop only opens its dialog if the binding was removed
		// in the meantime, which is the intended re-offer.
		if (viewState.globalShortcutConsented) {
			if (await globalShortcutStore.register()) return;
			shortcutReoffer = true;
		}

		shortcutPromptVisible = true;
	}

	async function handleGlobalCapture(): Promise<void> {
		if (viewState.captureHotkeyFocusWindow) {
			try {
				await invoke('focus_main_window');
			} catch (error) {
				errorStore.report(error, {
					feature: 'ui',
					userMessage: 'Could not bring the window forward for the capture shortcut',
					level: 'warn'
				});
			}
		}
		await captureClipboardLinks();
	}

	$effect(() => {
		const color = viewState.primaryColor;
		document.documentElement.style.setProperty('--primary-color', color);
	});

	$effect(() => {
		const bgColor = viewState.backgroundColor;
		document.documentElement.style.setProperty('--bg-color', bgColor);
	});

	// Markdown base font size (Settings → Reading): mirrored as a custom
	// property so every MarkdownRenderer scales its container and inner styles
	// follow, without prop drilling.
	$effect(() => {
		document.documentElement.style.setProperty(
			'--markdown-font-size',
			`${viewState.markdownFontSize}rem`
		);
	});

	// Glow switch: `html.glow-off` collapses `--glow-filter` and both
	// text-shadow vars to `none` (primary-color tinted).
	$effect(() => {
		document.documentElement.classList.toggle('glow-off', !viewState.glowEnabled);
	});

	/* 	$effect(() => {
		if (mainElement === undefined) return;

		mainElement.scrollTop = 100;

		if (viewState.loaded && mainElement) {
			setTimeout(() => {
				if (mainElement === undefined) return;
				mainElement.scrollTop = 0;
			}, 200);
		} 
	}); */

	// Wrap client-side navigations in a View Transition so elements that share
	// a `view-transition-name` across routes (e.g. the article/YouTube
	// thumbnail) morph into each other. SvelteKit has no built-in integration;
	// this is the documented `onNavigate` pattern.
	//
	// DISABLED: on WebKitGTK (Tauri's Linux webview) calling
	// `document.startViewTransition()` as the first trigger of accelerated
	// compositing SIGSEGVs the UI process — a release-build null-pointer crash,
	// not our code. See https://bugs.webkit.org/show_bug.cgi?id=321683
	// (and https://bugs.webkit.org/show_bug.cgi?id=323949). It reproduces on
	// WebKitGTK 2.52.6 (Ubuntu 26.04) regardless of
	// WEBKIT_DISABLE_DMABUF_RENDERER. Flip to true once Ubuntu ships a patched
	// WebKitGTK; the morph anchors (toThumbnailVTName) are already in place.
	//
	// The flag lives in `lib/utils/vtNames` because the `view-transition-name`
	// anchors are only applied while it is on: marking every thumbnail of a
	// wheel costs compositing work for nothing.

	/* 	onNavigate((navigation) => {
		if (!VIEW_TRANSITIONS_ENABLED) return;
		if (!document.startViewTransition) return;
		return new Promise<void>((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	}); */

	afterNavigate((navigation) => {
		recordNavigation(navigation.from?.url ?? null, navigation.to?.url ?? null);

		// The composer is pinned to the route it was opened on: navigating away
		// dismisses it (the draft stays on the slot for the next open).
		if (chatState.composerOpenFor) chatState.closeComposer();

		const ttsActive =
			ttsState.isPlaying ||
			ttsState.isPaused ||
			ttsState.isGenerating ||
			ttsState.addVoiceLoading ||
			!!ttsState.errorMessage;

		if (!ttsActive) {
			ttsState.clearPlaylist();
		}

		selectedArticlesStore.clear();
	});

	const ttsPlayerVisible = $derived(
		ttsState.isPlaying ||
			ttsState.isPaused ||
			ttsState.isGenerating ||
			ttsState.addVoiceLoading ||
			!!ttsState.errorMessage
	);

	// Real overlays: a modal or drawer owns the pointer and the keyboard. The
	// TTS mini strip is deliberately not one of them — it is ambient playback,
	// so it must not gate hotkeys (history navigation, grid presets…).
	const overlayActive = $derived(
		voiceSettingsState.ttsOpen ||
			drawersState.isOpen('settings') ||
			drawersState.isOpen('downloads') ||
			errorStore.open ||
			conversationMode
	);

	/** `overlayActive` plus the TTS strip: drives the (currently inert) blur class. */
	const blurActive = $derived(ttsPlayerVisible || overlayActive);

	// Mirror the overlay state into the store so descendant components (e.g.
	// MasonryGrid) can gate their hotkeys without prop drilling.
	$effect(() => {
		viewState.overlayOpen = overlayActive;
	});

	createHotkey(
		',',
		() => {
			voiceSettingsState.toggleTts();
		},
		{
			ignoreInputs: true
		}
	);

	createHotkey(
		'.',
		() => {
			drawersState.toggle('settings');
		},
		{
			ignoreInputs: true
		}
	);

	// F toggles the ArticleFilters left panel column. Closing always wins
	// over the overlay guard so F also dismisses the panel.
	createHotkey(
		'F',
		() => {
			if (articleFilters.filtersPanelVisible) {
				articleFilters.filtersPanelVisible = false;
				return;
			}
			if (viewState.overlayOpen) return;
			void articleFilters.openFiltersPanel();
		},
		{
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		}
	);

	// Shift+X is the keyboard equivalent of the clear-filters trigger: drop
	// every facet, the search term/draft and raw results in one press.
	// (Shift+F moved to the only-favorites toggle in ArticleList.)
	createHotkey(
		'Shift+X',
		() => articleFilters.clearAll(),
		() => ({
			enabled: articleFilters.hasClearable,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	createHotkey(
		'M',
		() => {
			conversationMode = !conversationMode;
		},
		{
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		}
	);

	createHotkey(
		'D',
		() => {
			const url = viewState.hoveredArticleUrl;
			if (url) selectedArticlesStore.toggle(url);
		},
		() => ({
			enabled:
				viewState.hoveredArticleUrl !== null &&
				!(page.url.pathname === '/' && viewState.activeProfileArticleTab === 'categories') &&
				!voiceSettingsState.ttsOpen &&
				!drawersState.isOpen('settings') &&
				!drawersState.isOpen('downloads') &&
				!conversationMode,
			ignoreInputs: true,
			preventDefault: true,
			stopPropagation: true
		})
	);

	createHotkey(
		'Shift+D',
		async () => {
			await selectedArticlesStore.deleteSelected();
		},
		() => ({
			enabled:
				selectedArticlesStore.selectedUrls.size > 0 &&
				!voiceSettingsState.ttsOpen &&
				!drawersState.isOpen('settings') &&
				!drawersState.isOpen('downloads') &&
				!conversationMode &&
				!(page.url.pathname === '/' && viewState.activeProfileArticleTab === 'categories'),
			ignoreInputs: true,
			preventDefault: true,
			stopPropagation: true
		})
	);

	// S speaks what is under the pointer: a registered markdown block wins over
	// the hovered article card, which keeps its previous behavior (summary).
	// It lives here instead of `+page.svelte` so every route gets it, including
	// the ones rendering AnalysisPanel / MarkdownModal / chat.
	createHotkey(
		'S',
		async () => {
			const target = ttsState.hoveredTarget;
			if (target) {
				const text = target.getText();
				if (!text.trim()) return;
				void ensureAudioContext();
				// The id hashes the text, so re-pressing on unchanged content
				// replays the cache while content that changed since the last
				// press regenerates.
				ttsState.setTextContents([text]);
				await ttsState.generateTTS(`target:${target.id}:${hashText(text)}`);
				return;
			}
			const url = viewState.hoveredArticleUrl;
			if (!url) return;
			void ensureAudioContext();
			await generateTTSfromArticleURL(url);
		},
		() => ({
			enabled: ttsState.hoveredTargetId !== null || viewState.hoveredArticleUrl !== null,
			ignoreInputs: true
		})
	);

	createHotkey(
		'Escape',
		() => {
			if (articleFilters.filtersPanelVisible) {
				articleFilters.clearAll();
				articleFilters.filtersPanelVisible = false;
				if (document.activeElement instanceof HTMLElement) {
					document.activeElement.blur();
				}
				return;
			}
			// A selection owns Escape before the filters panel; opening the
			// panel is only the fallback when nothing else is being dismissed.
			if (selectedArticlesStore.selectedUrls.size > 0) {
				selectedArticlesStore.clear();
				return;
			}
			void articleFilters.openFiltersPanel();
		},
		() => ({
			// While the composer is open Esc belongs to it (dismiss or close its
			// settings editor), and real overlays own the keyboard. The dashboard
			// additionally allows Esc to open the filters panel from an idle state.
			enabled:
				!composerOpen &&
				!viewState.overlayOpen &&
				(page.route.id === '/' ||
					articleFilters.filtersPanelVisible ||
					selectedArticlesStore.selectedUrls.size > 0),
			// Opening the panel focuses the page search input, so Escape must
			// work from inside inputs while it is visible; once closed, keep
			// inputs protected so typing there cannot clear article selections.
			ignoreInputs: !articleFilters.filtersPanelVisible,
			preventDefault: true,
			stopPropagation: true
		})
	);

	createHotkey(
		'Space',
		() => {
			if (page.route.id === '/chat/[id]') {
				chatState.requestFocus();
				return;
			}
			toggleComposer();
		},
		() => ({
			enabled:
				!voiceSettingsState.ttsOpen &&
				!drawersState.isOpen('settings') &&
				!drawersState.isOpen('downloads') &&
				!drawersState.isOpen('conversation-settings') &&
				!conversationMode,
			ignoreInputs: true,
			preventDefault: true,
			stopPropagation: true
		})
	);

	onMount(() => {
		startSettingsPersistence();
		startPromptsPersistence();
	});

	onMount(() => {
		// Tracks which markdown block is under the pointer for the S hotkey.
		return installTargetPointerTracking();
	});

	createHistoryHotkeys();

	onMount(() => {
		// Dev only: mirror the Rust-side log records into the webview console
		// (the plugin's Webview target emits them as `log://log` events).
		if (!import.meta.env.DEV) return;
		let detach: (() => void) | undefined;
		let disposed = false;
		void attachConsole()
			.then((cleanup) => {
				if (disposed) {
					cleanup();
				} else {
					detach = cleanup;
				}
			})
			.catch(() => {
				// Plain browser dev server (no Tauri): nothing to attach.
			});
		return () => {
			disposed = true;
			detach?.();
		};
	});

	onMount(() => {
		// Global safety net for errors that escape every local catch. They
		// report to the error center with `log: false`: the browser already
		// prints unhandled rejections and script errors on its own, and a
		// second copy would be noise.
		const handleRejection = (event: PromiseRejectionEvent): void => {
			errorStore.report(event.reason, {
				feature: 'ui',
				userMessage: 'Unhandled async failure',
				log: false
			});
		};
		const handleError = (event: ErrorEvent): void => {
			errorStore.report(event.error ?? event.message, {
				feature: 'ui',
				userMessage: 'Unhandled error',
				log: false
			});
		};
		window.addEventListener('unhandledrejection', handleRejection);
		window.addEventListener('error', handleError);
		return () => {
			window.removeEventListener('unhandledrejection', handleRejection);
			window.removeEventListener('error', handleError);
		};
	});

	onMount(() => {
		// External drops (links from a browser, text) go through the same
		// pipeline as the clipboard. `dragDropEnabled: false` in tauri.conf.json
		// keeps Tauri from intercepting drops so HTML5 events reach the webview.
		function isEditableTarget(event: DragEvent): boolean {
			return (
				event.target instanceof Element &&
				event.target.closest('input, textarea, [contenteditable="true"]') !== null
			);
		}

		function handleDragOver(event: DragEvent): void {
			if (event.defaultPrevented || isEditableTarget(event) || !event.dataTransfer) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = 'copy';
		}

		function handleDrop(event: DragEvent): void {
			if (event.defaultPrevented || isEditableTarget(event)) return;
			const text = extractDroppedText(event.dataTransfer);
			if (!text) return;
			event.preventDefault();
			void handleClipboardContent(text);
		}

		window.addEventListener('dragover', handleDragOver);
		window.addEventListener('drop', handleDrop);
		return () => {
			window.removeEventListener('dragover', handleDragOver);
			window.removeEventListener('drop', handleDrop);
		};
	});

	onMount(() => {
		const unlisteners: Array<() => void> = [];
		let disposed = false;

		function registerListener(event: string, handler: () => void): void {
			void listen(event, handler).then((cleanup) => {
				if (disposed) cleanup();
				else unlisteners.push(cleanup);
			});
		}

		registerListener(GLOBAL_CLIPBOARD_TRIGGER_EVENT, () => {
			void readClipboardAndHandle();
		});
		registerListener(GLOBAL_CAPTURE_ONLY_TRIGGER_EVENT, () => {
			void handleGlobalCapture();
		});

		void initGlobalShortcut();

		return () => {
			disposed = true;
			for (const unlisten of unlisteners) unlisten();
		};
	});
</script>

<main
	id="layout-main"
	bind:this={mainElement}
	class="container"
	class:blur-active={blurActive}
	class:flashy
	class:embeddings-processed={viewState.embeddingsProcessed}
>
	<!-- Root render boundary: a crashed view is replaced by the failed snippet
	  (and reported), while everything around it — modals, players, the error
	  center itself — keeps working. -->
	<svelte:boundary
		onerror={(error) => {
			errorStore.report(error, {
				feature: 'ui',
				userMessage: 'A view failed to render',
				log: false
			});
		}}
	>
		{@render children()}
		<!-- The error is already reported through onerror; only reset is needed here. -->
		<!-- eslint-disable-next-line @typescript-eslint/no-unused-vars -->
		{#snippet failed(error, reset)}
			<div class="render-boundary-fallback">
				<p>This view crashed while rendering.</p>
				<div class="render-boundary-actions">
					<Button onClick={reset}>Try again</Button>
					<Button onClick={() => window.location.reload()}>Reload</Button>
				</div>
			</div>
		{/snippet}
	</svelte:boundary>
</main>

<ErrorCenter />

<LoadingStatus />

{#if errorStore.open}
	<Modal show onClose={() => (errorStore.open = false)} ariaLabel="Error log">
		<ErrorLogModal />
	</Modal>
{/if}

{#if shortcutPromptVisible}
	<aside class="shortcut-prompt" role="region" aria-label="Global clipboard shortcut">
		<p>
			{#if shortcutReoffer}
				The global clipboard shortcut is not active. Enable it to send the clipboard to Things with <kbd
					>{globalShortcutStore.trigger ?? GLOBAL_CLIPBOARD_TRIGGER_LABEL}</kbd
				>.
			{:else}
				Use <kbd>{globalShortcutStore.trigger ?? GLOBAL_CLIPBOARD_TRIGGER_LABEL}</kbd> from any app to
				send the clipboard to Things. Your desktop will ask you to confirm it once.
			{/if}
		</p>
		{#if globalShortcutStore.error}
			<p class="shortcut-prompt-error">{globalShortcutStore.error}</p>
		{/if}
		<div class="shortcut-prompt-actions">
			<Button onClick={dismissShortcutPrompt} disabled={globalShortcutStore.busy}>Not now</Button>
			<Button onClick={() => void enableShortcut()} disabled={globalShortcutStore.busy}>
				{globalShortcutStore.busy ? 'Enabling…' : 'Enable shortcut'}
			</Button>
		</div>
	</aside>
{/if}

<!-- <TasksStatusBar /> -->

<TTSPlayer />

<FloatingYouTubePlayer />

{#if composerOpen && page.route.id !== '/chat/[id]'}
	<div class="chat-composer-overlay">
		<button
			type="button"
			class="chat-composer-overlay__backdrop"
			onclick={closeComposer}
			aria-label="Close chat composer"
		></button>
		<div class="chat-composer-overlay__bar">
			<ChatInputBar
				id={composerSlotId}
				scope={composerScope}
				canClear={!!composerSlot?.userPrompt.trim()}
				onClear={clearComposerDraft}
				onExit={closeComposer}
				onEscape={closeComposer}
				onSend={sendFromComposer}
			/>
		</div>
	</div>
{/if}

<!-- {#if ttsState.lastVoiceChunkIndex !== null}
	<div class="tts-chunk-log">
		{ttsState.lastVoiceChunkIndex >= 0
			? `Voice: #${ttsState.lastVoiceChunkIndex}`
			: 'Voice: default'}
	</div>
{/if} -->

{#if conversationMode}
	<ConversationMode onExit={() => (conversationMode = false)} />
{/if}

<Modal show={drawersState.isOpen('settings')} onClose={() => drawersState.close('settings')}>
	<SettingsModal />
</Modal>

<Drawer name="conversation-settings">
	<ConversationSettings />
</Drawer>

{#if drawersState.isOpen('downloads')}
	<DownloadModal />
{/if}

<style>
	:global(body) {
		margin: 0;
		font-size: 14px;
		/* border: 2px solid var(--gray-700); */
	}

	@font-face {
		font-family: 'BetterVCR';
		src: url('/BetterVCR 25.09.ttf') format('truetype');
		font-weight: normal;
		font-style: normal;
	}

	*,
	*::before,
	*::after {
		box-sizing: border-box;
	}

	:root {
		line-height: 24px;
		font-family: 'BetterVCR', monospace;

		--card-border-weigth: 1px;

		--font-primary-bold: 'MonaspaceXenonFrozenBold';

		--radius-sm: 6px;
		--radius-md: 10px;
		--radius-lg: 14px;

		/* Extra horizontal breathing room on ultra-wide displays; 0 elsewhere
		 * so normal windows keep the current edge-to-edge layout. The fixed
		 * dashboard toolbar reuses it to stay aligned with the padded grid. */
		--page-gutter-x: 10px;

		/* Width cap of the centered article list column (ArticleList). Rows
		 * stretch to this column; grid presets wrap inside it. */
		--article-list-max-width: 70rem;

		/* Floating corner widget: the minimized YouTube thumbnail and the TTS
		 * strip share this geometry so they stay stacked as one piece. */
		--float-anchor-right: 1.5rem;
		--float-anchor-bottom: 1.3rem;
		--float-mini-width: 260px;
		--float-mini-height: 146px; /* 260 * 9/16 — keep in sync with the width */

		--font-size-article-title: 0.9rem;

		--glow-sm: drop-shadow(0 0 5px color-mix(in srgb, var(--primary-color) 80%, transparent));
		--glow-md: drop-shadow(0 0 10px color-mix(in srgb, var(--primary-color) 40%, transparent));
		--glow-lg: drop-shadow(0 0 15px color-mix(in srgb, var(--primary-color) 40%, transparent));

		--toolbar-gradient: linear-gradient(
			45deg,
			rgba(0, 0, 0) 0%,
			var(--gray-900) 10%,
			color-mix(in srgb, var(--primary-color) 12%, rgb(12, 12, 12)) 20%,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--bg-color) 12%, rgb(13, 13, 13)) 60%,
			var(--gray-900) 90%,
			transparent 100%
		);

		--article-selected-gradient: linear-gradient(
			45deg,
			rgba(0, 0, 0) 0%,
			color-mix(in srgb, var(--primary-color) 20%, rgb(12, 12, 12)) 20%,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--primary-color) 2%, rgb(13, 13, 13)) 30%,
			var(--gray-900) 90%,
			transparent 100%
		);

		--article-toolbar-gradient: linear-gradient(
			45deg,
			rgba(0, 0, 0) 0%,

			color-mix(in srgb, var(--bg-color) 20%, rgb(12, 12, 12)) 20%,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--bg-color) 2%, rgb(13, 13, 13)) 30%,
			var(--gray-900) 90%,
			transparent 100%
		);

		--toolbar-gradient-inverse: linear-gradient(
			45deg,
			rgba(0, 0, 0) 0%,
			transparent 10%,
			color-mix(in srgb, var(--bg-color) 12%, rgb(12, 12, 12)) 20%,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--primary-color) 12%, rgb(13, 13, 13)) 60%,
			transparent 65%,
			transparent 100%
		);

		/* The whole icon-glow filter as one value so the toolbar toggle can
		 * collapse it to `none` (a blanket `filter: none !important` would also
		 * kill unrelated filters such as the emoji tint). Tinted with the active
		 * primary color. */
		--glow-filter: var(--glow-sm) var(--glow-md) var(--glow-lg);

		--glow-text:
			0 0 5px color-mix(in srgb, var(--primary-color) 55%, transparent),
			0 0 10px color-mix(in srgb, var(--primary-color) 40%, transparent),
			0 0 15px color-mix(in srgb, white 40%, transparent);

		--comment-color: rgb(254, 255, 183);

		--gray-100: rgb(219, 219, 219);
		--gray-200: rgb(196, 194, 194);
		--gray-300: rgb(173, 172, 172);
		--gray-500: rgb(133, 133, 133);
		--gray-700: rgb(58, 57, 57);
		--gray-800: rgb(2, 2, 2);
		--gray-900: rgb(12, 12, 12);

		--modal-background: rgb(22, 22, 22);

		--article-border: var(--gray-900);

		color: var(--gray-100);

		--scrollbar-size: 2px;
		--scrollbar-thumb: rgba(255, 255, 255, 0.25);
		--scrollbar-thumb-hover: var(--bg-color);
		--scrollbar-thumb-active: rgba(255, 255, 255, 0.65);

		font-synthesis: none;
		text-rendering: optimizeLegibility;
		/* -webkit-font-smoothing: antialiased; */
		-moz-osx-font-smoothing: grayscale;
		-webkit-text-size-adjust: 100%;
	}

	/* Glow switch (dashboard toolbar toggle): one class flip collapses the icon
	 * filter and both text-shadow vars, so no descendant override is needed. */
	:global(html.glow-off) {
		--glow-filter: none;
		--glow-text: none;
		--luminous-text-shadow: none;
	}

	:global(button) {
		all: unset;
	}

	/* Estado normal: definí todo acá */
	:global(::-webkit-scrollbar) {
		width: 6px;
		height: var(--scrollbar-size);
	}

	:global(::-webkit-scrollbar-track) {
		background: transparent;
	}

	:global(::-webkit-scrollbar-thumb) {
		background-color: var(--gray-700);
		background-clip: padding-box;
	}

	/* Hover: solo cambia background-color, NO uses el shorthand background
   (resetea background-clip y el thumb parece otro más ancho) */
	:global(::-webkit-scrollbar-thumb:hover) {
		background-color: var(--primary-color);
		width: 3px;
	}

	:global(::-webkit-scrollbar-thumb:active) {
		background-color: var(--scrollbar-thumb-active);
	}

	:global(::-webkit-scrollbar-button) {
		display: none;
	}

	:global(::-webkit-scrollbar-corner) {
		background: transparent;
	}

	/* Ultra-wide gutter: the 2200px breakpoint covers 21:9 (2560x1080,
	 * 3440x1440) and 32:9 displays. Content is inset with padding rather than
	 * a max-width so the masonry grid keeps scaling its columns while the
	 * line length stays reasonable. */
	@media (min-width: 2200px) {
		:root {
			--page-gutter-x: clamp(10rem, 20vw, 50rem);
		}
	}

	main {
		display: flex;
		position: relative;
		flex-direction: column;
		align-items: center;

		box-sizing: border-box;
		margin: 0;
		/* padding-inline: var(--page-gutter-x); */
		overflow-y: auto;
		/* scrollbar-gutter: stable; */
		height: 100vh;
		/* scroll-behavior: smooth removed: it glided every programmatic scroll
		 * (goto, scrollIntoView, anchor restores) over many frames, reading as
		 * lag after navigation. scroll-padding-top still applies. */
		scroll-padding-top: 5rem;
		/* transition: filter 300ms cubic-bezier(0.4, 0, 0.2, 1); */
		border-bottom: none;
		border-top: none;
	}

	/* Background layer: painted on a viewport-fixed pseudo-element instead of
	 * `background-attachment: fixed` on `main`. The attachment mode forces a
	 * full repaint of the element's background on every scroll step; a fixed
	 * pseudo-element paints once and lets the compositor scroll over it.
	 * z-index: -1 keeps it behind `main`'s children (which carry z-index: 1
	 * via `main > *`); `main` itself has no background so the layer shows. */
	main::before {
		position: fixed;
		inset: 0;
		z-index: -1;
		pointer-events: none;

		background-size: 100% 150%;
		content: '';
	}

	main.embeddings-processed::after {
		position: fixed;
		transform: translateY(-120%);
		z-index: 9999;
		mix-blend-mode: screen;
		animation: sweep-overlay 1s ease-in-out forwards;
		inset: 0;
		background: linear-gradient(
			0deg,
			rgba(0, 255, 128, 0) 0%,
			rgba(0, 255, 128, 0) 20%,
			var(--bg-color) 30%,
			rgba(0, 255, 128, 0) 70%,
			rgba(0, 255, 128, 0) 100%
		);
		pointer-events: none;
		content: '';
	}

	.flashy {
		animation: flashy 2s ease-in-out infinite;
	}

	@keyframes sweep-overlay {
		from {
			transform: translateY(-100%);
		}
		to {
			transform: translateY(100%);
		}
	}

	@keyframes gradient {
		0% {
			background-position: 0% 50%;
		}
		50% {
			background-position: 10% 10%;
		}
		100% {
			background-position: 0% 50%;
		}
	}

	@keyframes flashy {
		0% {
			background-position: 0% 0%;
		}
		50% {
			background-position: 8% 5%;
		}
		100% {
			background-position: 0% 0%;
		}
	}

	/* Route fragments sit above main::before and anchor their own absolute
	   children; the rendered snippet is global because Svelte cannot see it. */
	main > :global(*) {
		position: relative;
		z-index: 1;
	}

	/* Tooltip singleton (`@/lib/actions/tooltip` creates one element for the
	 * whole app and portals it to `document.body`), so it lives outside any
	 * component's scope and needs global rules. */
	:global(.tooltip) {
		position: fixed;
		box-sizing: border-box;
		outline: none;
		border: none;
		border-radius: var(--radius-sm);
		/* No backdrop-filter: one element is fine, but a blur re-filters the
		 * backdrop on every frame while the pointer moves. */
		background: var(--gray-900);
		color: var(--gray-100);
		padding: 0.4rem 0.7rem;
		font-size: 0.7rem;
		white-space: pre-wrap;
		z-index: 9999;
		pointer-events: none;
		max-width: 600px;
		overflow: hidden;
		text-overflow: ellipsis;
		transform: translate(-50%, -100%);
		margin-top: -8px;
		opacity: 0;
		/* Hidden means "not painted": the element stays in the DOM (it is the
		 * shared portal) but costs no layer and no compositing work. */
		visibility: hidden;
		transition:
			opacity 0.15s,
			visibility 0.15s;
		word-wrap: break-word;
		font-weight: bold;
	}

	:global(.tooltip.visible) {
		opacity: 1;
		visibility: visible;
	}

	/* Article titles get a larger font; other tooltips keep the base size. */
	:global(.tooltip.tooltip-title) {
		font-size: 0.9rem;
	}

	/* Profile summaries: name on a bold line, body at normal weight in a narrower box. */
	:global(.tooltip.tooltip-summary) {
		max-width: 360px;
		font-size: 0.78rem;
		font-weight: normal;
		line-height: 1.35;
	}

	:global(.tooltip-heading) {
		display: block;
		margin-bottom: 0.25rem;
		font-weight: bold;
	}

	:global(.tooltip-bottom) {
		transform: translate(-50%, 0);
		margin-top: 8px;
	}

	:global(.tooltip-left) {
		transform: translate(-100%, -50%);
		margin-left: -8px;
	}

	:global(.tooltip-right) {
		transform: translate(0, -50%);
		margin-left: 8px;
	}

	/* Floating chat composer: same bar as the chat view, anchored to the
	 * viewport bottom with the same margins. The backdrop is an invisible
	 * click-catcher, so the page stays visible and one click dismisses. */
	.chat-composer-overlay {
		position: fixed;
		inset: 0;
		z-index: 8000;
		pointer-events: none;
	}

	.chat-composer-overlay__backdrop {
		position: absolute;
		inset: 0;
		cursor: default;
		pointer-events: auto;
	}

	.chat-composer-overlay__bar {
		position: absolute;
		inset: auto 0 0 0;
		margin: 0 3rem 2rem;
		pointer-events: auto;
	}

	/* First-run offer for the OS-global clipboard shortcut. Sits above the app
	 * but below the modal layer, and never blocks the rest of the UI. */
	.shortcut-prompt {
		position: fixed;
		right: 1.5rem;
		bottom: 1.5rem;
		z-index: 9000;
		width: min(360px, calc(100vw - 3rem));
		padding: 1rem 1.1rem;
		border: 1px solid var(--article-border);
		border-radius: var(--radius-md);
		background: rgba(0, 0, 0, 0.92);
		backdrop-filter: blur(10px);
		font-size: 0.85rem;
		line-height: 1.4;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}

	.shortcut-prompt p {
		margin: 0;
	}

	.shortcut-prompt kbd {
		color: var(--primary-color);
		border: 1px solid var(--article-border);
		border-radius: var(--radius-sm);
		padding: 0.05rem 0.3rem;
	}

	.shortcut-prompt-error {
		color: #ff8a8a;
	}

	.shortcut-prompt-actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
	}

	/* Root render boundary fallback: the crashed view's replacement. Kept
	 * minimal on purpose — it must be able to render when nothing else can. */
	.render-boundary-fallback {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 1rem;
		height: 100vh;
		color: var(--gray-200);
	}

	.render-boundary-actions {
		display: flex;
		gap: 0.5rem;
	}
</style>
