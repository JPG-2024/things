<script lang="ts">
	import { tick } from 'svelte';
	import { fade } from 'svelte/transition';
	import Textarea from '@/components/inputs/Textarea.component.svelte';
	import Button from '@/components/inputs/Button.component.svelte';
	import LanguageDropdown from '@/components/inputs/LanguageDropdown.svelte';
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import Icon from '@/components/Icon.svelte';
	import ToggleIcon from '@/components/ToggleIcon.svelte';
	import SimilarEmbeddingsComponent from '@/components/Tasks/SimilarEmbeddingsComponent.svelte';
	import { viewState, CHAT_REASONING_EFFORT_OPTIONS } from '@/stores/viewStore.svelte';
	import { chatState, type ChatMessage } from '@/stores/chatStore.svelte';
	import { playerStore } from '@/stores/playerStore.svelte';
	import type { ChatScope } from '@/lib/utils/chatScope';
	import { presetTransition } from '@/lib/utils/itemTransitions';
	import ReasoningPanel from '@/components/ReasoningPanel.component.svelte';
	import ConversationSettingsModal from '@/components/modals/ConversationSettingsModal.svelte';
	import type { ChatReasoningEffort } from '@/stores/viewStore.svelte';
	import ChatAgentSteps from '@/components/ChatAgentSteps.component.svelte';
	import ChatArticleBriefs from '@/components/ChatArticleBriefs.component.svelte';
	import ChatContext from '@/components/ChatContext.svelte';
	import MarkdownModal from '@/components/MarkdownModal.svelte';
	import { createHotkey } from '@tanstack/svelte-hotkeys';

	let { onExit, id }: { onExit: () => void; id: string } = $props();

	const slot = $derived(chatState.getSlot(id));
	const playerOpen = $derived(playerStore.active !== null);
	const messageEnter = presetTransition('rise', { duration: 180 });
	let reasoningMenuOpen = $state(false);
	let settingsOpen = $state(false);
	let messagesContainer = $state<HTMLDivElement | null>(null);
	let viewEl = $state<HTMLDivElement | null>(null);
	let inputBarHeight = $state(0);
	let scrollFrame = 0;

	// The chat is now the active route, so the scope comes from the slot that
	// captured it when the chat was opened — never from `page.params`.
	const scope: ChatScope = $derived(slot.scope ?? { kind: 'library', label: null });

	// One status line for the whole in-flight turn: window progress wins, then
	// the pre-token placeholder. A pending agent step already shows `running…`,
	// so it suppresses the placeholder instead of stacking two signals.
	const hasReasoningText = $derived(
		slot.messages.some(
			(m) => m.role === 'reasoning' && (m.segments ?? []).some((s) => s.text.length > 0)
		)
	);
	const statusLine: string | null = $derived(
		slot.windowStatus ??
			(slot.streaming &&
			!slot.streamedText.trim() &&
			!hasReasoningText &&
			!slot.streamedSteps.some((step) => !step.done)
				? 'Thinking…'
				: null)
	);

	// Inline-text scope (clipboard): the chip rides on the first user bubble and
	// opens the hidden context. It follows the FileDigit toggle: context off
	// means neither the chip nor the text is sent.
	const firstUserMessageId = $derived(slot.messages.find((msg) => msg.role === 'user')?.id ?? null);
	const showContext = $derived(scope.kind === 'text' && !!scope.text?.trim() && slot.searchEnabled);
	const contextText = $derived(scope.kind === 'text' ? (scope.text ?? '') : '');
	const contextDetail = $derived(contextText ? `${contextText.length} chars` : undefined);
	let contextModalOpen = $state(false);

	function toggleReasoningMenu() {
		reasoningMenuOpen = !reasoningMenuOpen;
	}

	function selectReasoningEffort(effort: ChatReasoningEffort) {
		chatState.selectReasoningEffort(effort);
		reasoningMenuOpen = false;
	}

	function handleLanguageSelect(lang: string) {
		slot.targetLang = lang;
	}

	// Sticky bottom is a persistent flag updated on real scroll events, not a
	// per-frame distance check: the list can grow well past any threshold in
	// one frame (sources strip, article briefs), which silently disengaged the
	// follow for the rest of the turn. Growing content fires no scroll event,
	// so the flag is always captured before the DOM grows.
	let pinnedToBottom = $state(true);

	function nearBottom(el: HTMLDivElement): boolean {
		return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
	}

	function handleMessagesScroll() {
		const el = messagesContainer;
		if (el) pinnedToBottom = nearBottom(el);
	}

	function scheduleScroll(force = false) {
		if (scrollFrame) return;
		scrollFrame = requestAnimationFrame(() => {
			scrollFrame = 0;
			const el = messagesContainer;
			if (!el) return;
			if (force || pinnedToBottom) {
				el.scrollTop = el.scrollHeight;
				pinnedToBottom = true;
			}
		});
	}

	function handleSendPrompt() {
		const trimmed = slot.userPrompt.trim();
		if (!trimmed || slot.streaming || slot.searching || slot.translating) return;
		slot.userPrompt = '';
		void chatState.send(id, trimmed);
	}

	function handleClear() {
		chatState.resetSlot(id);
	}

	function handleExit() {
		chatState.resetSlot(id);
		onExit();
	}

	function handleStop() {
		chatState.stop(id);
	}

	/**
	 * Esc closes the settings editor first; only a second Esc exits the chat.
	 * The hotkey manager fires every matching registration on one keypress, so
	 * the chat handler must be disabled while the editor owns the key.
	 */
	createHotkey('Escape', handleExit, () => ({
		enabled: !settingsOpen,
		ignoreInputs: false,
		preventDefault: true,
		stopPropagation: true
	}));

	// Shift+Enter sends from the textarea; plain Enter keeps inserting a newline.
	createHotkey('Shift+Enter', handleSendPrompt, () => ({
		enabled: !settingsOpen && !slot.streaming && !slot.searching && !slot.translating,
		ignoreInputs: false,
		preventDefault: true,
		stopPropagation: true
	}));

	// The translate picker follows a Settings language change only while it
	// still sits on the previous default; a deliberate selection is kept.
	// `lastAppLang` is a plain variable so writing it cannot re-trigger this effect.
	let lastAppLang = viewState.language;
	$effect(() => {
		if (viewState.language === lastAppLang) return;
		if (slot.targetLang === lastAppLang) slot.targetLang = viewState.language;
		lastAppLang = viewState.language;
	});

	$effect(() => () => {
		if (scrollFrame) cancelAnimationFrame(scrollFrame);
	});

	$effect(() => {
		void slot.scrollPulse;
		// A fresh user message opens a new turn: follow it even if an earlier
		// layout jump (sources strip, briefs) already broke the sticky pin.
		const lastMessage = slot.messages[slot.messages.length - 1];
		scheduleScroll(lastMessage?.role === 'user');
	});

	$effect(() => {
		// Auto-focus the input on mount; viewEl is bound, so this runs after mount.
		if (viewEl) {
			const el = viewEl;
			void tick().then(() => {
				const input = el.querySelector<HTMLTextAreaElement>('textarea.text-input');
				input?.focus();
			});
		}
	});

	// Launcher-initiated prompts (e.g. the takeaways icon): consumed and cleared
	// here, watching the store rather than only mount so it also lands while the
	// chat is already open. A launched prompt always reads the current article.
	$effect(() => {
		chatState.consumePendingPrompt(id, scope);
	});
</script>

<div bind:this={viewEl} class="chat-view">
	<div
		class="chat-view__messages"
		bind:this={messagesContainer}
		onscroll={handleMessagesScroll}
		style:padding-bottom={`calc(${inputBarHeight || 100}px + 5rem)`}
	>
		{#if slot.messages.length === 0 && !slot.streaming}
			<div class="chat-view__empty">
				<p>Start a conversation...</p>
				<span class="chat-view__hint">[Shift+Enter] to send · [Esc] to close</span>
			</div>
		{/if}

		{#each slot.messages as msg (msg.id)}
			<div
				class="chat-view__message"
				class:chat-view__message--user={msg.role === 'user'}
				class:chat-view__message--assistant={msg.role === 'assistant'}
				class:chat-view__message--reasoning={msg.role === 'reasoning'}
				in:messageEnter
			>
				{#if msg.role === 'user'}
					{#if msg.id === firstUserMessageId && showContext}
						<ChatContext
							icon="ClipboardList"
							label={scope.label ?? 'context'}
							detail={contextDetail}
							title="Clipboard context — click to view"
							onClick={() => (contextModalOpen = true)}
						/>
					{/if}
					<p class="chat-view__user-text">{msg.content}</p>
				{:else if msg.role === 'reasoning'}
					{#if msg.segments && msg.segments.length > 0}
						<div class="chat-view__reasoning-panels" in:messageEnter>
							{#each msg.segments as seg (seg.id)}
								<ReasoningPanel
									reasoning={seg.text}
									streaming={seg.streaming}
									label={seg.label}
									title={seg.title}
								/>
							{/each}
						</div>
					{/if}
				{:else if msg.id === slot.activeAssistantId}
					<div class="chat-view__assistant-content">
						{#if slot.streamedSteps.length > 0}
							<ChatAgentSteps steps={slot.streamedSteps} />
						{/if}
						{#if slot.streamedArticles.length > 0}
							<ChatArticleBriefs articles={slot.streamedArticles} />
						{/if}
						{#if statusLine}
							<span class="chat-view__thinking" role="status" aria-live="polite">
								{statusLine}
							</span>
						{/if}
						{#if slot.streamedText}
							<MarkdownRenderer content={slot.streamedText} />
						{/if}
					</div>
				{:else}
					{@render assistantMessage(msg)}
				{/if}
			</div>

			{#if msg.role === 'assistant' && msg.sources && msg.sources.length > 0}
				<div class="chat-view__sources" in:messageEnter>
					<SimilarEmbeddingsComponent
						id="analysis"
						results={msg.sources}
						label="Sources"
						enabled={false}
						articleUrl={null}
					/>
				</div>
			{:else if msg.role === 'assistant' && msg.scopeMiss}
				<p class="chat-view__scope-miss" in:messageEnter>No indexed chunks in {msg.scopeMiss}.</p>
			{/if}
		{/each}

		{#if slot.error}
			<div class="chat-view__error" transition:fade={{ duration: 180 }}>
				<p>Error: {slot.error}</p>
				<button type="button" onclick={() => (slot.error = null)}>×</button>
			</div>
		{/if}
	</div>

	<div class="chat-view__input-bar-container">
		<div
			class="chat-view__input-bar"
			class:chat-view__input-bar--player-open={playerOpen}
			bind:clientHeight={inputBarHeight}
			in:messageEnter
		>
			<div class="chat-view__controls" role="toolbar" aria-label="Chat actions">
				{#if slot.searchEnabled && scope.kind !== 'library'}
					<button
						type="button"
						class="chat-view__scope"
						class:chat-view__scope--library={viewState.chatSearchScope === 'library'}
						onclick={() => chatState.toggleScope()}
						aria-pressed={viewState.chatSearchScope === 'view'}
						title={viewState.chatSearchScope === 'view'
							? `Retrieving only from ${scope.label} — click to search the whole library`
							: `Retrieving from the whole library — click to search only ${scope.label}`}
					>
						{viewState.chatSearchScope === 'view' ? scope.label : 'library'}
					</button>
				{/if}
				<div class="chat-view__icon-grid">
					<ToggleIcon
						name="FileDigit"
						checked={slot.searchEnabled}
						size={20}
						tooltipProps={{ content: 'search context in embeddings' }}
						onClick={() => chatState.toggleSearch(id)}
					/>
					<ToggleIcon
						name="FileSearchCorner"
						checked={viewState.chatAgentEnabled}
						size={20}
						tooltipProps={{ content: 'agent loop: search and read article bodies' }}
						onClick={() => chatState.toggleAgent()}
					/>
					<div class="chat-view__reasoning-wrap">
						<button
							type="button"
							class="chat-view__reasoning-btn"
							class:chat-view__reasoning-btn--active={viewState.chatReasoningEffort !== 'none'}
							onclick={toggleReasoningMenu}
							aria-label="Reasoning effort"
							title="reasoning effort: plain answers and the agent's conclusion"
							aria-expanded={reasoningMenuOpen}
						>
							<Icon name="Lightbulb" size={20} color={viewState.primaryColor} />
						</button>
						{#if reasoningMenuOpen}
							<button
								type="button"
								class="chat-view__menu-backdrop"
								onclick={() => (reasoningMenuOpen = false)}
								aria-label="Close reasoning menu"
							></button>
							<div class="chat-view__reasoning-menu" role="menu">
								{#each CHAT_REASONING_EFFORT_OPTIONS as effort (effort.value)}
									<button
										type="button"
										class="chat-view__reasoning-item"
										class:chat-view__reasoning-item--selected={viewState.chatReasoningEffort ===
											effort.value}
										role="menuitemradio"
										aria-checked={viewState.chatReasoningEffort === effort.value}
										onclick={() => selectReasoningEffort(effort.value)}
									>
										<Icon
											name="Dot"
											size={14}
											color={viewState.chatReasoningEffort === effort.value
												? 'var(--primary-color)'
												: 'transparent'}
										/>
										{effort.label}
									</button>
								{/each}
							</div>
						{/if}
					</div>
					<div class="chat-view__language-wrap">
						<LanguageDropdown
							bind:value={slot.targetLang}
							busy={slot.translating}
							active={slot.targetLang !== viewState.language}
							onSelect={handleLanguageSelect}
							tooltip="translate your messages"
							size={20}
						/>
					</div>
					<button
						type="button"
						class="chat-view__settings-btn"
						onclick={() => {
							reasoningMenuOpen = false;
							settingsOpen = true;
						}}
						aria-label="Edit assistant style"
						title="edit assistant style"
					>
						<Icon name="Settings" size={20} color={viewState.primaryColor} />
					</button>
					{#if slot.messages.length > 0}
						<button
							type="button"
							class="chat-view__clear-btn"
							onclick={handleClear}
							aria-label="Clear chat"
						>
							<Icon name="Trash2" size={20} color={viewState.primaryColor} />
						</button>
					{/if}
					<button
						type="button"
						class="chat-view__exit-btn"
						onclick={handleExit}
						aria-label="Close chat"
					>
						<Icon name="X" size={20} color={viewState.primaryColor} />
					</button>
				</div>
			</div>
			<div class="chat-view__composer">
				{#if slot.searching}
					<span class="chat-view__searching">Searching sources…</span>
				{:else if slot.translating}
					<span class="chat-view__searching">Translating…</span>
				{/if}
				<div class="chat-view__input-wrap">
					<Textarea
						bind:value={slot.userPrompt}
						autofocus
						placeholder="Send a message..."
						disabled={slot.streaming || slot.searching}
					/>
					<Button onClick={handleSendPrompt}>send</Button>
					{#if slot.streaming || slot.translating}
						<button
							type="button"
							class="chat-view__stop-btn"
							onclick={handleStop}
							aria-label="Stop generation"
						>
							<Icon name="Square" size={16} color={viewState.primaryColor} />
							<span>Stop</span>
						</button>
					{/if}
				</div>
			</div>
		</div>
	</div>
</div>

{#snippet assistantMessage(msg: ChatMessage)}
	<div class="chat-view__assistant-content">
		{#if msg.steps && msg.steps.length > 0}
			<ChatAgentSteps steps={msg.steps} />
		{/if}
		{#if msg.articleBriefs && msg.articleBriefs.length > 0}
			<ChatArticleBriefs articles={msg.articleBriefs} />
		{/if}
		{#if msg.content}
			<MarkdownRenderer content={msg.content} />
		{:else if msg.done}
			<span class="chat-view__no-answer">No final response from the model</span>
		{/if}
	</div>
{/snippet}

<!-- Outside the chat column: the settings editor owns its own fixed backdrop. -->
<ConversationSettingsModal show={settingsOpen} onClose={() => (settingsOpen = false)} />

<!-- Also outside the message column: `.chat-view__message` uses paint
     containment, which would trap a fixed backdrop inside the bubble. -->
<MarkdownModal
	show={contextModalOpen}
	content={contextText}
	title={`Context: ${scope.label ?? 'text'}`}
	onClose={() => (contextModalOpen = false)}
	compact
	maxWidth="900px"
/>

<style>
	.chat-view {
		position: relative;
		display: flex;
		flex-direction: column;
		width: 100%;
		flex: 1;
		min-height: 0;
		overflow: hidden;
		font-family: var(--font-secondary);
		background-image: linear-gradient(
			130deg,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--bg-color) 12%, black)
		);
	}

	.chat-view__controls {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		flex-shrink: 0;
	}

	.chat-view__icon-grid {
		display: grid;
		grid-template-columns: repeat(4, 36px);
		gap: 0.25rem;
		align-items: center;
		justify-items: center;
	}

	.chat-view__language-wrap {
		display: inline-flex;
		justify-content: center;
	}

	/* Retrieval scope: `this article` / `this profile` / `this category` when
	   the search is narrowed, `library` when the chip was clicked off. */
	.chat-view__scope {
		all: unset;
		cursor: pointer;
		padding: 0.2rem 0.55rem;
		border-radius: var(--radius-lg);
		border: 1px solid color-mix(in srgb, var(--primary-color) 45%, transparent);
		color: var(--primary-color);
		font-size: 0.68rem;
		line-height: 1.2;
		white-space: nowrap;
		opacity: 0.9;
		transition: opacity 0.15s;
	}

	.chat-view__scope:hover {
		opacity: 1;
	}

	.chat-view__scope--library {
		border-color: var(--gray-300);
		color: rgba(255, 255, 255, 0.5);
	}

	.chat-view__clear-btn,
	.chat-view__exit-btn,
	.chat-view__settings-btn {
		all: unset;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		border-radius: 50%;
		cursor: pointer;
		opacity: 0.7;
		transition: opacity 0.2s;
	}

	.chat-view__clear-btn:hover,
	.chat-view__exit-btn:hover,
	.chat-view__settings-btn:hover {
		opacity: 1;
	}

	.chat-view__reasoning-wrap {
		position: relative;
		display: inline-flex;
	}

	.chat-view__reasoning-btn {
		all: unset;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		border-radius: 50%;
		cursor: pointer;
		opacity: 0.7;
		transition: opacity 0.15s;
	}

	.chat-view__reasoning-btn:hover {
		opacity: 1;
	}

	.chat-view__reasoning-btn--active {
		opacity: 1;
	}

	.chat-view__menu-backdrop {
		all: unset;
		position: fixed;
		inset: 0;
		z-index: 1;
		cursor: default;
	}

	.chat-view__reasoning-menu {
		position: absolute;
		bottom: calc(100% + 0.5rem);
		left: 0;
		z-index: 2;
		display: flex;
		flex-direction: column;
		min-width: 8rem;
		padding: 0.3rem;
		border-radius: var(--radius-md);
		border: 1px solid rgba(255, 255, 255, 0.12);
		background: rgba(14, 14, 14, 0.98);
	}

	.chat-view__reasoning-item {
		all: unset;
		display: flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.35rem 0.5rem;
		border-radius: var(--radius-sm);
		font-size: 0.8rem;
		color: rgba(255, 255, 255, 0.7);
		cursor: pointer;
		white-space: nowrap;
	}

	.chat-view__reasoning-item:hover {
		background: rgba(255, 255, 255, 0.06);
		color: white;
	}

	.chat-view__reasoning-item--selected {
		color: var(--primary-color);
	}

	.chat-view__no-answer {
		font-size: 0.75rem;
		font-style: italic;
		color: rgba(255, 255, 255, 0.3);
	}

	.chat-view__messages {
		display: flex;
		flex-direction: column;
		gap: 3rem;
		flex: 1;
		min-height: 0;
		padding: 4rem 8rem;
		overflow-y: scroll;
	}

	.chat-view__empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		height: 100%;
		color: var(--primary-color);
		font-size: 1.05rem;
		gap: 0.5rem;
	}

	.chat-view__hint {
		font-size: 0.78rem;
		opacity: 0.6;
		color: var(--bg-color);
	}

	.chat-view__message {
		max-width: 85%;
		padding: 0.5rem 1rem;
		font-size: 0.8rem;
		line-height: 1.6;
		color: var(--primary-color);
		contain: content;
	}

	.chat-view__message--user {
		align-self: flex-end;
		border: 1px solid var(--primary-color);
		border-radius: var(--radius-lg);
		border-style: dashed;
	}

	.chat-view__message--assistant {
		align-self: flex-start;
		max-width: 100%;
		padding-inline: 0;
	}

	/* The dedicated reasoning message stacks one panel per trace. */
	.chat-view__message--reasoning {
		align-self: flex-start;
		max-width: 100%;
		padding-inline: 0;
	}

	.chat-view__reasoning-panels {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.chat-view__user-text {
		margin: 0;
		white-space: pre-wrap;
		word-wrap: break-word;
	}

	.chat-view__assistant-content {
		min-height: 1.2rem;
	}

	.chat-view__thinking {
		color: rgba(255, 255, 255, 0.4);
		font-style: italic;
	}

	.chat-view__error {
		align-self: center;
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem 1rem;
		border-radius: var(--radius-md);
		background: rgba(255, 0, 0, 0.1);
		color: #ff5a5a;
		border: 1px solid rgba(255, 0, 0, 0.3);
		font-size: 0.9rem;
	}

	.chat-view__error button {
		all: unset;
		cursor: pointer;
		font-size: 1.2rem;
		line-height: 1;
		opacity: 0.7;
	}

	.chat-view__error button:hover {
		opacity: 1;
	}

	.chat-view__input-bar-container {
		position: absolute;
		inset: auto 0 0 0;
		margin: 0 3rem 4rem;
		background: transparent;
		pointer-events: none;
	}

	.chat-view__input-bar {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-shrink: 0;
		padding: 1rem 1rem;
		pointer-events: auto;
		background: var(--toolbar-gradient);
		border-radius: var(--radius-lg);
	}

	.chat-view__input-bar--player-open {
		margin-right: 30%;
		transition: margin-right 200ms ease;
	}

	.chat-view__composer {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		min-width: 0;
	}

	.chat-view__input-wrap {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.chat-view__input-wrap :global(.text-input) {
		flex: 1;
		min-width: 0;
	}

	.chat-view__searching {
		font-size: 0.75rem;
		font-style: italic;
		color: rgba(255, 255, 255, 0.4);
		white-space: nowrap;
	}

	/* Sources strip reuses SimilarEmbeddingsComponent: align it like the
	 * assistant bubbles and let the thumbnails size the row. */
	.chat-view__sources {
		align-self: flex-start;
		max-width: 100%;
	}

	.chat-view__messages :global(.similar-embeddings) {
		max-width: 100%;
	}

	.chat-view__scope-miss {
		align-self: flex-start;
		margin: 0;
		max-width: 85%;
		font-size: 0.72rem;
		font-style: italic;
		color: rgba(255, 255, 255, 0.35);
	}

	.chat-view__stop-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.45rem 0.9rem;

		background: transparent;
		font-size: 0.85rem;
		cursor: pointer;
		white-space: nowrap;
	}

	.chat-view__stop-btn:hover {
		background: rgba(255, 80, 80, 0.18);
	}
</style>
