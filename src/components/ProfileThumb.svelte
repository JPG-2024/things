<script lang="ts">
	import type { Snippet } from 'svelte';
	import { profileTooltip } from '@/lib/actions/profileTooltip';
	import { type TooltipOptions } from '@/lib/actions/tooltip';
	import { getMediaSrc, isResolvedMediaSrc } from '@/lib/utils/files';
	import Icon from '@/components/Icon.svelte';

	interface Props {
		/** Raw media filename or an already-resolved src (asset src, dev `/@fs` path, remote favicon, data URI). */
		src?: string | null;
		alt?: string;
		/** Text shown on hover. */
		tooltip?: string;
		/** Extra tooltip options (position, ignoreMenuCtx…). */
		tooltipProps?: TooltipOptions;
		/** When set, hovering lazily fetches this profile's generated summary
		 * (memoized per session) and shows it as a summary tooltip titled with
		 * `tooltip` (see the `profileTooltip` action). */
		profileId?: string | null;
		/** Thumb edge length in px. */
		size?: number;
		shape?: 'circle' | 'rounded';
		/** When set, the component owns the button and fires this on click. */
		onClick?: () => void;
		/** Hover forwarding for callers that used to own the wrapper button. */
		onMouseEnter?: () => void;
		onMouseLeave?: () => void;
		/** Accessible name of the button (defaults to `tooltip ?? alt`). */
		ariaLabel?: string;
		/** Raise the thumb with a shadow ring (thumbs floating over card media). */
		elevated?: boolean;
		/** Keep a plain `img`: for thumbs that live inside a caller-owned button
		 * (nested buttons are invalid HTML). */
		decorative?: boolean;
		/** Shown when there is no resolvable image: `'badge'` renders the
		 * built-in raw-text ClipboardType badge, a snippet renders caller
		 * content, and `null`/omitted keeps the component empty. */
		fallback?: Snippet | 'badge' | null;
	}

	let {
		src = null,
		alt = '',
		tooltip = undefined,
		tooltipProps = undefined,
		profileId = null,
		size = 40,
		shape = 'circle',
		onClick = undefined,
		onMouseEnter = undefined,
		onMouseLeave = undefined,
		ariaLabel = undefined,
		elevated = false,
		decorative = false,
		fallback = null
	}: Props = $props();

	let resolvedSrc = $state<string | null>(null);

	$effect(() => {
		const raw = src;
		if (!raw) {
			resolvedSrc = null;
			return;
		}
		// Already a resolved src (converted asset src, dev `/@fs` media path,
		// remote favicon, data/blob URI): use as-is.
		if (isResolvedMediaSrc(raw)) {
			resolvedSrc = raw;
			return;
		}
		let active = true;
		getMediaSrc(raw)
			.then((resolved) => {
				if (active) resolvedSrc = resolved;
			})
			.catch(() => {
				if (active) resolvedSrc = null;
			});
		return () => {
			active = false;
		};
	});
</script>

{#snippet thumbImg(hidden: boolean)}
	<img
		class="profile-thumb"
		class:rounded={shape === 'rounded'}
		class:elevated
		src={resolvedSrc}
		{alt}
		aria-hidden={hidden ? true : undefined}
		style:width="{size}px"
		style:height="{size}px"
		use:profileTooltip={{ profileId, content: tooltip, ...tooltipProps }}
	/>
{/snippet}

{#snippet rawBadge()}
	<span
		class="thumb-fallback"
		class:rounded={shape === 'rounded'}
		style:width="{size}px"
		style:height="{size}px"
		aria-hidden="true"
	>
		<Icon name="ClipboardType" size={Math.max(16, Math.round(size / 2))} color="var(--bg-color)" />
	</span>
{/snippet}

{#if resolvedSrc}
	{#if decorative || !onClick}
		{@render thumbImg(decorative)}
	{:else}
		<button
			type="button"
			class="thumb-btn"
			class:rounded={shape === 'rounded'}
			onclick={() => onClick?.()}
			onmouseenter={() => onMouseEnter?.()}
			onmouseleave={() => onMouseLeave?.()}
			aria-label={ariaLabel ?? tooltip ?? alt}
		>
			{@render thumbImg(false)}
		</button>
	{/if}
{:else if fallback === 'badge'}
	{@render rawBadge()}
{:else if typeof fallback === 'function'}
	{@render fallback()}
{/if}

<style>
	.thumb-btn {
		all: unset;
		cursor: pointer;
		display: inline-flex;
		padding: 0;
		flex-shrink: 0;
		border-radius: 50%;
	}

	.thumb-btn.rounded {
		border-radius: var(--radius-sm);
	}

	/* `all: unset` removes the native focus ring; restore a visible one. */
	.thumb-btn:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 2px;
	}

	.profile-thumb {
		display: block;
		border-radius: var(--radius-md);
		object-fit: cover;
		flex-shrink: 0;
		transition: transform 0.1s;
	}

	.profile-thumb.rounded {
		border-radius: var(--radius-sm);
	}

	/* Thumbs floating over card media (stacks, corner attribution). */
	.profile-thumb.elevated {
		box-shadow:
			0 0 0 1px rgba(0, 0, 0, 0.4),
			0 1px 2px rgba(0, 0, 0, 0.35);
	}

	/* Raw-text fallback: a badge shaped like the avatar, never clickable. */
	.thumb-fallback {
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: 50%;
		flex-shrink: 0;
		pointer-events: none;
	}

	.thumb-fallback.rounded {
		border-radius: var(--radius-sm);
	}
</style>
