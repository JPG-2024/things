<script lang="ts">
	import { tick } from 'svelte';
	import Textarea from '@/components/inputs/Textarea.component.svelte';
	import Button from '@/components/inputs/Button.component.svelte';
	import RangeSelector from '@/components/inputs/RangeSelector.svelte';
	import LanguageDropdown from '@/components/inputs/LanguageDropdown.svelte';
	import AgentDropdown from '@/components/inputs/AgentDropdown.svelte';
	import Icon from '@/components/Icon.svelte';
	import ToggleIcon from '@/components/ToggleIcon.svelte';
	import ConversationSettingsModal from '@/components/modals/ConversationSettingsModal.svelte';
	import { viewState, CHAT_REASONING_EFFORT_OPTIONS } from '@/stores/viewStore.svelte';
	import { hasAgentTools } from '@/runners/agent/definitions';
	import { chatState } from '@/stores/chatStore.svelte';
	import { playerStore } from '@/stores/playerStore.svelte';
	import type { ChatScope } from '@/lib/utils/chatScope';
	import { presetTransition } from '@/lib/utils/itemTransitions';
	import { createHotkey } from '@tanstack/svelte-hotkeys';

	type Props = {
		id: string;
		/** Retrieval scope shown in the chip: the route scope in the floating
		 * composer, the captured slot scope in the chat view (clipboard text). */
		scope: ChatScope;
		/** Rendered height, so the chat view can pad its message list. */
		height?: number;
		/** Host-owned: whether the trash is offered and what it clears. */
		canClear?: boolean;
		onClear: () => void;
		onExit: () => void;
		onEscape: () => void;
		onSend: () => void;
	};

	let {
		id,
		scope,
		height = $bindable(0),
		canClear = false,
		onClear,
		onExit,
		onEscape,
		onSend
	}: Props = $props();

	const slot = $derived(chatState.getSlot(id));
	const playerOpen = $derived(playerStore.active !== null);
	const messageEnter = presetTransition('rise', { duration: 180 });
	let reasoningMenuOpen = $state(false);
	let settingsOpen = $state(false);
	let barEl = $state<HTMLDivElement | null>(null);

	function toggleReasoningMenu() {
		reasoningMenuOpen = !reasoningMenuOpen;
	}

	function handleLanguageSelect(lang: string) {
		slot.targetLang = lang;
	}

	function handleAgentSelect(id: string) {
		viewState.setActiveChatAgent(id);
	}

	/** Alt+A cycles agents: the mode switch is the only global chat preference. */
	function cycleChatAgent() {
		const agents = viewState.chatAgents;
		if (agents.length < 2) return;
		const index = agents.findIndex((agent) => agent.id === viewState.activeChatAgent.id);
		viewState.setActiveChatAgent(agents[(index + 1) % agents.length].id);
	}

	function handleStop() {
		chatState.stop(id);
	}

	/**
	 * Esc closes the settings editor first; only a second Esc reaches the
	 * host. The hotkey manager fires every matching registration on one
	 * keypress, so this handler must be disabled while the editor owns the key.
	 */
	createHotkey(
		'Escape',
		() => onEscape(),
		() => ({
			enabled: !settingsOpen,
			ignoreInputs: false,
			preventDefault: true,
			stopPropagation: true
		})
	);

	// Shift+Enter sends from the textarea; plain Enter keeps inserting a newline.
	createHotkey(
		'Shift+Enter',
		() => onSend(),
		() => ({
			enabled: !settingsOpen && !slot.streaming && !slot.searching && !slot.translating,
			ignoreInputs: false,
			preventDefault: true,
			stopPropagation: true
		})
	);

	// Alt+A never types a character, so it can fire while the draft has focus.
	createHotkey('Alt+A', cycleChatAgent, () => ({
		enabled: !settingsOpen,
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

	// Focus on mount (the composer opening) and whenever the host asks for it
	// (Space on the chat page focuses the inline bar).
	$effect(() => {
		void chatState.focusPulse;
		if (!barEl) return;
		const el = barEl;
		void tick().then(() => {
			el.querySelector<HTMLTextAreaElement>('textarea.text-input')?.focus();
		});
	});
</script>

<div
	class="chat-input-bar"
	class:chat-input-bar--player-open={playerOpen}
	bind:this={barEl}
	bind:clientHeight={height}
	in:messageEnter
>
	<div class="chat-input-bar__composer">
		{#if slot.searching}
			<span class="chat-input-bar__searching">Searching sources…</span>
		{:else if slot.translating}
			<span class="chat-input-bar__searching">Translating…</span>
		{/if}
		<div class="chat-input-bar__input-wrap">
			<Textarea
				bind:value={slot.userPrompt}
				placeholder="Send a message..."
				disabled={slot.streaming || slot.searching}
			/>
			<Button onClick={onSend}>send</Button>
			{#if slot.streaming || slot.translating}
				<button
					type="button"
					class="chat-input-bar__stop-btn"
					onclick={handleStop}
					aria-label="Stop generation"
				>
					<Icon name="Square" size={16} color={viewState.primaryColor} />
					<span>Stop</span>
				</button>
			{/if}
		</div>
	</div>
	<div class="chat-input-bar__controls" role="toolbar" aria-label="Chat actions">
		{#if scope.kind !== 'library'}
			<button
				type="button"
				class="chat-input-bar__scope"
				class:chat-input-bar__scope--library={viewState.chatSearchScope === 'library'}
				onclick={() => chatState.toggleScope()}
				aria-pressed={viewState.chatSearchScope === 'view'}
				title={viewState.chatSearchScope === 'view'
					? `Retrieving only from ${scope.label} — click to search the whole library`
					: `Retrieving from the whole library — click to search only ${scope.label}`}
			>
				{viewState.chatSearchScope === 'view' ? scope.label : 'library'}
			</button>
		{/if}
		<div class="chat-input-bar__agent-wrap">
			<AgentDropdown
				value={viewState.chatActiveAgentId}
				onSelect={handleAgentSelect}
				tooltip="chat agent (Alt+A cycles)"
			/>
			<span
				class="chat-input-bar__agent"
				class:chat-input-bar__agent--tools={hasAgentTools(viewState.activeChatAgent)}
				title={hasAgentTools(viewState.activeChatAgent)
					? 'agent: search and read before answering'
					: 'agent: answers in one pass'}
			>
				{viewState.activeChatAgent.name}
			</span>
		</div>
		<div class="chat-input-bar__icon-grid">
			<div class="chat-input-bar__reasoning-wrap">
				<button
					type="button"
					class="chat-input-bar__reasoning-btn"
					class:chat-input-bar__reasoning-btn--active={viewState.chatReasoningEffort !== 'none'}
					onclick={toggleReasoningMenu}
					aria-label="Reasoning effort"
					title={`reasoning effort: ${viewState.chatReasoningEffort}`}
					aria-expanded={reasoningMenuOpen}
				>
					<Icon name="Lightbulb" size={20} color={viewState.primaryColor} />
				</button>
				{#if reasoningMenuOpen}
					<button
						type="button"
						class="chat-input-bar__menu-backdrop"
						onclick={() => (reasoningMenuOpen = false)}
						aria-label="Close reasoning menu"
					></button>
					<div class="chat-input-bar__reasoning-menu" role="dialog" aria-label="Reasoning effort">
						<RangeSelector
							id="chat-reasoning-effort"
							label="Reasoning effort"
							width="300px"
							values={CHAT_REASONING_EFFORT_OPTIONS}
							value={viewState.chatReasoningEffort}
							onChange={(effort) => chatState.selectReasoningEffort(effort)}
							onCommit={() => (reasoningMenuOpen = false)}
						/>
					</div>
				{/if}
			</div>
			<div class="chat-input-bar__language-wrap">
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
				class="chat-input-bar__settings-btn"
				onclick={() => {
					reasoningMenuOpen = false;
					settingsOpen = true;
				}}
				aria-label="Edit assistant style"
				title="edit assistant style"
			>
				<Icon name="Settings" size={20} color={viewState.primaryColor} />
			</button>
			{#if canClear}
				<button
					type="button"
					class="chat-input-bar__clear-btn"
					onclick={onClear}
					aria-label="Clear chat"
				>
					<Icon name="Trash2" size={20} color={viewState.primaryColor} />
				</button>
			{/if}
			<!-- 			<button
				type="button"
				class="chat-input-bar__exit-btn"
				onclick={onExit}
				aria-label="Close chat"
			>
				<Icon name="X" size={20} color={viewState.primaryColor} />
			</button> -->
		</div>
	</div>
</div>

<!-- The editor owns its own fixed backdrop; the layer restores pointer events
     when the bar sits inside a pass-through container. -->
<div class="chat-input-bar__modal-layer">
	<ConversationSettingsModal show={settingsOpen} onClose={() => (settingsOpen = false)} />
</div>

<style>
	.chat-input-bar {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 0.75rem;
		flex-shrink: 0;
		padding: 1rem 1rem;
		pointer-events: auto;
		background: var(--toolbar-gradient);
		border-radius: var(--radius-lg);
		font-family: var(--font-secondary);
		border-top: 1px solid rgba(243, 243, 243, 0.148);
		border-bottom: 1px solid rgba(243, 243, 243, 0.148);
		filter: drop-shadow(0px 0px 5px black);
	}

	.chat-input-bar--player-open {
		margin-right: 30%;
		transition: margin-right 200ms ease;
	}

	.chat-input-bar__controls {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem;
		flex-shrink: 0;
	}

	.chat-input-bar__icon-grid {
		display: grid;
		grid-template-columns: repeat(4, 36px);
		gap: 0.25rem;
		align-items: center;
		justify-items: center;
	}

	.chat-input-bar__language-wrap {
		display: inline-flex;
		justify-content: center;
	}

	.chat-input-bar__agent-wrap {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
	}

	/* Active agent: `research`-style agents light up, plain chat stays muted. */
	.chat-input-bar__agent {
		display: inline-flex;
		align-items: center;
		max-width: 9rem;
		padding: 0.2rem 0.55rem;
		border-radius: var(--radius-sm);

		color: rgba(255, 255, 255, 0.5);
		font-size: 0.68rem;
		line-height: 1.2;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.chat-input-bar__agent--tools {
		color: white;
		opacity: 0.9;
	}

	/* Retrieval scope: `this article` / `this profile` / `this category` when
	   the search is narrowed, `library` when the chip was clicked off. */
	.chat-input-bar__scope {
		all: unset;
		cursor: pointer;
		padding: 0.2rem 0.55rem;
		border-radius: var(--radius-sm);
		/* border: 1px solid color-mix(in srgb, var(--primary-color) 45%, transparent); */
		color: white;
		font-size: 0.68rem;
		line-height: 1.2;
		white-space: nowrap;
		opacity: 0.9;
		transition: opacity 0.15s;
	}

	.chat-input-bar__scope:hover {
		opacity: 1;
	}

	.chat-input-bar__scope--library {
		border-color: var(--gray-300);
		color: rgba(255, 255, 255, 0.5);
	}

	.chat-input-bar__clear-btn,
	.chat-input-bar__exit-btn,
	.chat-input-bar__settings-btn {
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

	.chat-input-bar__clear-btn:hover,
	.chat-input-bar__exit-btn:hover,
	.chat-input-bar__settings-btn:hover {
		opacity: 1;
	}

	.chat-input-bar__reasoning-wrap {
		position: relative;
		display: inline-flex;
	}

	.chat-input-bar__reasoning-btn {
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

	.chat-input-bar__reasoning-btn:hover {
		opacity: 1;
	}

	.chat-input-bar__reasoning-btn--active {
		opacity: 1;
	}

	.chat-input-bar__menu-backdrop {
		all: unset;
		position: fixed;
		inset: 0;
		z-index: 1;
		cursor: default;
	}

	.chat-input-bar__reasoning-menu {
		position: absolute;
		bottom: calc(100% + 0.5rem);
		left: 0;
		z-index: 2;
		display: flex;
		flex-direction: column;
		width: max-content;
		padding: 1rem;
		border-radius: var(--radius-md);
		border: 1px solid rgba(255, 255, 255, 0.12);
		background: rgba(14, 14, 14, 0.98);
	}

	.chat-input-bar__composer {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		width: 100%;
		min-width: 0;
	}

	.chat-input-bar__input-wrap {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
	}

	.chat-input-bar__input-wrap :global(.text-input) {
		flex: 1;
		min-width: 0;
	}

	.chat-input-bar__searching {
		font-size: 0.75rem;
		font-style: italic;
		color: rgba(255, 255, 255, 0.4);
		white-space: nowrap;
	}

	.chat-input-bar__stop-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.45rem 0.9rem;

		background: transparent;
		font-size: 0.85rem;
		cursor: pointer;
		white-space: nowrap;
	}

	.chat-input-bar__stop-btn:hover {
		background: rgba(255, 80, 80, 0.18);
	}

	.chat-input-bar__modal-layer {
		pointer-events: auto;
	}
</style>
