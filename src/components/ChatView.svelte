<script lang="ts">
	import { fade } from 'svelte/transition';
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import SimilarEmbeddingsComponent from '@/components/Tasks/SimilarEmbeddingsComponent.svelte';
	import { chatState, type ChatMessage } from '@/stores/chatStore.svelte';
	import type { ChatScope } from '@/lib/utils/chatScope';
	import { presetTransition } from '@/lib/utils/itemTransitions';
	import ReasoningPanel from '@/components/ReasoningPanel.component.svelte';
	import ChatAgentSteps from '@/components/ChatAgentSteps.component.svelte';
	import ChatArticleBriefs from '@/components/ChatArticleBriefs.component.svelte';
	import ChatContext from '@/components/ChatContext.svelte';
	import MarkdownModal from '@/components/MarkdownModal.svelte';
	import ChatInputBar from '@/components/ChatInputBar.svelte';

	let { onExit, id }: { onExit: () => void; id: string } = $props();

	const slot = $derived(chatState.getSlot(id));
	const messageEnter = presetTransition('rise', { duration: 180 });
	let messagesContainer = $state<HTMLDivElement | null>(null);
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

	// Launcher-initiated prompts (e.g. the takeaways icon): consumed and cleared
	// here, watching the store rather than only mount so it also lands while the
	// chat is already open. A launched prompt always reads the current article.
	$effect(() => {
		chatState.consumePendingPrompt(id, scope);
	});
</script>

<div class="chat-view">
	<div
		class="chat-view__messages"
		bind:this={messagesContainer}
		onscroll={handleMessagesScroll}
		style:padding-bottom={`calc(${inputBarHeight || 100}px + 5rem)`}
	>
		<div class="chat-view__column page-content">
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
	</div>

	<div class="chat-view__input-bar-container">
		<ChatInputBar
			{id}
			{scope}
			bind:height={inputBarHeight}
			canClear={slot.messages.length > 0}
			onClear={handleClear}
			onExit={handleExit}
			onEscape={handleExit}
			onSend={handleSendPrompt}
		/>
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

<!-- Outside the message column: `.chat-view__message` uses paint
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
		background-image: linear-gradient(
			130deg,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--bg-color) 12%, black)
		);
	}

	.chat-view__no-answer {
		font-size: 0.75rem;
		font-style: italic;
		color: rgba(255, 255, 255, 0.3);
	}

	.chat-view__messages {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		padding: 4rem 8rem;
		overflow-y: scroll;
	}

	.chat-view__column {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 3rem;
		min-width: 0;
	}

	.chat-view__empty {
		display: flex;
		flex: 1;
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
		padding: 1rem;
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
		width: min(var(--max-content-width, 70rem), calc(100% - 4rem));
		margin: 0 auto 4rem;
		background: transparent;
		pointer-events: none;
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
</style>
