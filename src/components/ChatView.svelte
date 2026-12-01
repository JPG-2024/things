<script lang="ts">
	import { tick } from 'svelte';
	import Textarea from '@/components/inputs/Textarea.component.svelte';
	import Button from '@/components/inputs/Button.component.svelte';
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import Icon from '@/components/Icon.svelte';
	import ToggleIcon from '@/components/ToggleIcon.svelte';
	import SimilarEmbeddingsComponent from '@/components/Tasks/SimilarEmbeddingsComponent.svelte';
	import { viewState, CHAT_REASONING_EFFORT_OPTIONS } from '@/stores/viewStore.svelte';
	import { chatState, type ChatMessage } from '@/stores/chatStore.svelte';
	import type { ChatScope } from '@/lib/utils/chatScope';
	import ReasoningPanel from '@/components/ReasoningPanel.component.svelte';
	import ConversationSettingsModal from '@/components/modals/ConversationSettingsModal.svelte';
	import type { ChatReasoningEffort } from '@/stores/viewStore.svelte';
	import ChatAgentSteps from '@/components/ChatAgentSteps.component.svelte';
	import ChatArticleBriefs from '@/components/ChatArticleBriefs.component.svelte';
	import { createHotkey } from '@tanstack/svelte-hotkeys';

	let { onExit, id }: { onExit: () => void; id: string } = $props();

	const slot = $derived(chatState.getSlot(id));
	let reasoningMenuOpen = $state(false);
	let settingsOpen = $state(false);
	let messagesContainer = $state<HTMLDivElement | null>(null);
	let viewEl = $state<HTMLDivElement | null>(null);
	let scrollFrame = 0;

	// The chat is now the active route, so the scope comes from the slot that
	// captured it when the chat was opened — never from `page.params`.
	const scope: ChatScope = $derived(slot.scope ?? { kind: 'library', label: null });

	// One status line for the whole in-flight turn: window progress wins, then
	// the pre-token placeholder. A pending agent step already shows `running…`,
	// so it suppresses the placeholder instead of stacking two signals.
	const statusLine: string | null = $derived(
		slot.windowStatus ??
			(slot.streaming &&
			!slot.streamedText.trim() &&
			!slot.streamedReasoning &&
			!slot.streamedSteps.some((step) => !step.done)
				? 'Thinking…'
				: null)
	);

	function toggleReasoningMenu() {
		reasoningMenuOpen = !reasoningMenuOpen;
	}

	function selectReasoningEffort(effort: ChatReasoningEffort) {
		chatState.selectReasoningEffort(effort);
		reasoningMenuOpen = false;
	}

	function scheduleScroll() {
		if (scrollFrame) return;
		scrollFrame = requestAnimationFrame(() => {
			scrollFrame = 0;
			const el = messagesContainer;
			if (!el) return;
			// Sticky bottom: never yank the view back down if the user scrolled
			// up to read while tokens keep arriving.
			if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
				el.scrollTop = el.scrollHeight;
			}
		});
	}

	function handleSendPrompt() {
		const trimmed = slot.userPrompt.trim();
		if (!trimmed || slot.streaming || slot.searching) return;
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
		enabled: !settingsOpen && !slot.streaming && !slot.searching,
		ignoreInputs: false,
		preventDefault: true,
		stopPropagation: true
	}));

	$effect(() => () => {
		if (scrollFrame) cancelAnimationFrame(scrollFrame);
	});

	$effect(() => {
		void slot.scrollPulse;
		scheduleScroll();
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
	<div class="chat-view__header">
		<span class="chat-view__title">Chat</span>
		<div class="chat-view__actions">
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
			<ToggleIcon
				name="FileDigit"
				checked={slot.searchEnabled}
				size={18}
				tooltipProps={{ content: 'search context in embeddings' }}
				onClick={() => chatState.toggleSearch(id)}
			/>
			<ToggleIcon
				name="Bot"
				checked={viewState.chatAgentEnabled}
				size={18}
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
					title="reasoning effort sent as-is to the provider"
					aria-expanded={reasoningMenuOpen}
				>
					<Icon name="Brain" size={18} color={viewState.primaryColor} />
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
				<Icon name="ScrollText" size={18} color={viewState.primaryColor} />
			</button>
			{#if slot.messages.length > 0}
				<button
					type="button"
					class="chat-view__clear-btn"
					onclick={handleClear}
					aria-label="Clear chat"
				>
					<Icon name="Trash2" size={18} color={viewState.primaryColor} />
				</button>
			{/if}
			<button
				type="button"
				class="chat-view__exit-btn"
				onclick={handleExit}
				aria-label="Close chat"
			>
				<Icon name="X" size={18} color={viewState.primaryColor} />
			</button>
		</div>
	</div>

	<div class="chat-view__messages" bind:this={messagesContainer}>
		{#if slot.messages.length === 0 && !slot.streaming}
			<div class="chat-view__empty">
				<p>Start a conversation...</p>
				<span class="chat-view__hint">Shift+Enter to send · Esc to close</span>
			</div>
		{/if}

		{#each slot.messages as msg (msg.id)}
			<div
				class="chat-view__message"
				class:chat-view__message--user={msg.role === 'user'}
				class:chat-view__message--assistant={msg.role === 'assistant'}
			>
				{#if msg.role === 'user'}
					<p class="chat-view__user-text">{msg.content}</p>
				{:else if msg.id === slot.activeAssistantId}
					<div class="chat-view__assistant-content">
						{#if slot.streamedSteps.length > 0}
							<ChatAgentSteps steps={slot.streamedSteps} />
						{/if}
						{#if slot.streamedArticles.length > 0}
							<ChatArticleBriefs articles={slot.streamedArticles} />
						{/if}
						{#if slot.streamedReasoning}
							<!-- `streaming` means "the model is thinking right now", not
							     "the turn is open": the panel collapses and relabels once
							     the answer starts arriving. -->
							<ReasoningPanel
								reasoning={slot.streamedReasoning}
								streaming={slot.streaming && !slot.streamedText.trim()}
							/>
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
				<SimilarEmbeddingsComponent
					id="analysis"
					results={msg.sources}
					label="Sources"
					enabled={false}
					articleUrl={null}
				/>
			{:else if msg.role === 'assistant' && msg.scopeMiss}
				<p class="chat-view__scope-miss">No indexed chunks in {msg.scopeMiss}.</p>
			{/if}
		{/each}

		{#if slot.error}
			<div class="chat-view__error">
				<p>Error: {slot.error}</p>
				<button type="button" onclick={() => (slot.error = null)}>×</button>
			</div>
		{/if}
	</div>

	<div class="chat-view__input-bar">
		{#if slot.searching}
			<span class="chat-view__searching">Searching sources…</span>
		{/if}
		<div class="chat-view__input-wrap">
			<Textarea
				bind:value={slot.userPrompt}
				autofocus
				placeholder="Send a message..."
				disabled={slot.streaming || slot.searching}
			/>
			<Button onClick={handleSendPrompt}>send</Button>
		</div>
		{#if slot.streaming}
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

{#snippet assistantMessage(msg: ChatMessage)}
	<div class="chat-view__assistant-content">
		{#if msg.steps && msg.steps.length > 0}
			<ChatAgentSteps steps={msg.steps} />
		{/if}
		{#if msg.articleBriefs && msg.articleBriefs.length > 0}
			<ChatArticleBriefs articles={msg.articleBriefs} />
		{/if}
		{#if msg.reasoning}
			<ReasoningPanel reasoning={msg.reasoning} />
		{/if}
		{#if msg.content}
			<MarkdownRenderer content={msg.content} />
		{:else if msg.reasoning}
			<span class="chat-view__no-answer">No final response from the model</span>
		{/if}
	</div>
{/snippet}

<!-- Outside the chat column: the settings editor owns its own fixed backdrop. -->
<ConversationSettingsModal show={settingsOpen} onClose={() => (settingsOpen = false)} />

<style>
	.chat-view {
		display: flex;
		flex-direction: column;
		width: 100%;
		flex: 1;
		min-height: 0;
		overflow: hidden;
		font-family: var(--font-secondary);
		background: rgba(35, 35, 35, 0.95);
	}

	.chat-view__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 1rem 1.5rem;

		flex-shrink: 0;
	}

	.chat-view__title {
		font-size: 0.9rem;
		font-weight: 600;
		color: var(--primary-color);
	}

	.chat-view__actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 0.5rem;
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
		top: calc(100% + 0.25rem);
		right: 0;
		z-index: 2;
		display: flex;
		flex-direction: column;
		min-width: 8rem;
		padding: 0.3rem;
		border-radius: var(--radius-md);
		border: 1px solid rgba(255, 255, 255, 0.12);
		background: rgba(14, 14, 14, 0.98);
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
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
		gap: 1rem;
		flex: 1;
		min-height: 0;
		padding: 1.25rem 1.5rem;
		overflow-y: scroll;
	}

	.chat-view__empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		height: 100%;
		color: rgba(255, 255, 255, 0.25);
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
		padding: 0.75rem 1rem;
		font-size: 0.8rem;
		line-height: 1.6;
		color: var(--bg-color);
		contain: content;
	}

	.chat-view__message--user {
		align-self: flex-end;
		background: rgba(255, 255, 255, 0.05);
		border-radius: var(--radius-md);
	}

	.chat-view__message--assistant {
		align-self: flex-start;
		max-width: 100%;
		padding-inline: 0;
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

	.chat-view__input-bar {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-shrink: 0;
		padding: 0.9rem 1.5rem;
		background: rgba(0, 0, 0, 0.2);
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
	.chat-view__messages :global(.similar-embeddings) {
		align-self: flex-start;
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
