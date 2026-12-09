<script lang="ts">
	import Modal from './Modal.svelte';
	import MarkdownRenderer from './MarkdownRenderer.svelte';
	import ToggleIcon from './ToggleIcon.svelte';

	interface Props {
		show?: boolean;
		content?: string | null;
		loading?: boolean;
		title?: string | null;
		onClose: () => void;
		/** Shows the markdown/raw toggle. Default true. */
		rawToggle?: boolean;
		/** Text shown when there is no content. */
		emptyMessage?: string;
		/** Tighter padding for previews. */
		compact?: boolean;
		maxWidth?: string;
	}

	let {
		show = false,
		content = null,
		loading = false,
		title = null,
		onClose,
		rawToggle = true,
		emptyMessage = 'No content available.',
		compact = false,
		maxWidth = '1200px'
	}: Props = $props();

	/** `true` shows the stored markdown source verbatim instead of rendering it. */
	let showRaw = $state(false);
</script>

<Modal {show} {onClose} {maxWidth} ariaLabel={title ?? 'Content'}>
	<div class="markdown-modal" class:markdown-modal--compact={compact}>
		{#if title || (rawToggle && content)}
			<div class="markdown-modal-header">
				{#if title}
					<h2 class="markdown-modal-title">{title}</h2>
				{/if}
				{#if rawToggle && content}
					<ToggleIcon
						name="Code"
						bind:checked={showRaw}
						size={18}
						label={showRaw ? 'Raw' : 'Markdown'}
						tooltipProps={{ content: showRaw ? 'show rendered markdown' : 'show raw source' }}
					/>
				{/if}
			</div>
		{/if}
		{#if content}
			<div class="markdown-modal-body">
				{#if showRaw}
					<pre class="markdown-modal-raw">{content}</pre>
				{:else}
					<MarkdownRenderer {content} translatable />
				{/if}
			</div>
		{:else if loading}
			<div class="markdown-modal-empty">
				<p>Loading content...</p>
			</div>
		{:else}
			<div class="markdown-modal-empty">
				<p>{emptyMessage}</p>
			</div>
		{/if}
	</div>
</Modal>

<style>
	.markdown-modal {
		padding: 3rem;
		overflow-y: auto;
		width: 100%;
	}

	.markdown-modal--compact {
		padding: 1.5rem;
	}

	.markdown-modal-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1.5rem;
		margin: 0 0 1.5rem 0;
	}

	.markdown-modal-title {
		font-family: var(--font-secondary);
		font-size: 1.5rem;
		font-weight: 600;
		margin: 0;
		color: var(--text-color);
	}

	.markdown-modal-body {
		font-size: 1rem;
		line-height: 1.6;
		color: var(--text-color);
	}

	.markdown-modal-raw {
		font-family: monospace;
		font-size: 0.875rem;
		line-height: 1.6;
		margin: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.markdown-modal-empty {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 200px;
		color: var(--text-color-muted, #999);
		font-style: italic;
	}
</style>
