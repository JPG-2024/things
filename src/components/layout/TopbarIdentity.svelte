<script lang="ts">
	import Icon from '@/components/Icon.svelte';
	import ProfileThumb from '@/components/ProfileThumb.svelte';
	import RevealText from '@/components/RevealText.svelte';
	import TopbarBack from '@/components/layout/TopbarBack.svelte';
	import { textDropTarget } from '@/lib/actions/textDropTarget';

	interface Props {
		/** Plain label rendered next to the optional thumb. */
		name?: string;
		/** Optional round thumbnail (e.g. profile picture). Omit for name-only bars. */
		thumbSrc?: string | null;
		/** When set with `thumbSrc`, the thumb lazily shows this profile's summary. */
		profileId?: string | null;
		/** Icon shown in place of the thumb when `thumbSrc` is missing (e.g. 'User'). */
		fallbackIcon?: string;
		/** Optional icon rendered at the left of the name (e.g. 'Tag'). */
		iconName?: string;
		/** Back handler; defaults to navigating back. */
		onBack?: () => void;
		/** When set, the identity is a plain-text drop target. */
		onDropText?: (text: string) => void | Promise<void>;
		/** Shows a loading cue while a dropped sample is being embedded. */
		dropLoading?: boolean;
		/** Re-triggers the name reveal after a successful drop. */
		repaint?: number;
	}

	let {
		name,
		thumbSrc,
		profileId = null,
		fallbackIcon,
		iconName,
		onBack,
		onDropText,
		dropLoading = false,
		repaint = 0
	}: Props = $props();
</script>

<div class="topbar-identity">
	<TopbarBack {onBack} />
	{#if name}
		<div class="identity" class:drop-target={Boolean(onDropText)} use:textDropTarget={onDropText}>
			{#if thumbSrc}
				<ProfileThumb src={thumbSrc} tooltip={name} {profileId} size={40} decorative />
			{:else if fallbackIcon}
				<Icon name={fallbackIcon} ariaLabel={name} />
			{/if}
			{#if iconName}
				<span class="identity-icon">
					<Icon name={iconName} ariaLabel={name} />
				</span>
			{/if}
			<span class="name" class:name--reveal={Boolean(onDropText)}>
				{#if onDropText}
					<RevealText text={name} fontSize="1.15rem" {repaint}>
						{#snippet icon()}
							<Icon name="FileDigit" size={14} color="var(--primary-color)" />
						{/snippet}
					</RevealText>
				{:else}
					{name}
				{/if}
			</span>
			{#if dropLoading}
				<span class="identity-drop-loading" aria-label="Adding embedding sample">
					<Icon name="LoaderCircle" size={14} class="spin" />
				</span>
			{/if}
		</div>
	{/if}
</div>

<style>
	.topbar-identity {
		display: flex;
		align-items: center;
		gap: 1rem;
		min-width: 0;
	}

	.identity {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		min-width: 0;
		max-width: 40ch;
		padding: 0.15rem 0.35rem;
		border: 1px dashed transparent;
		border-radius: var(--radius-sm);
		transition:
			background 0.15s,
			border-color 0.15s;
	}

	.identity.drop-target:global(.drop-over) {
		background: color-mix(in srgb, var(--primary-color) 18%, transparent);
		border-color: var(--primary-color);
	}

	.identity-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.name {
		font-size: 1.15rem;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.name--reveal {
		display: inline-flex;
		align-items: center;
		min-width: 0;
	}

	.name--reveal :global(.reveal-text) {
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.identity-drop-loading {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--primary-color);
	}

	.identity-drop-loading :global(.spin) {
		animation: identity-spin 0.8s linear infinite;
	}

	@keyframes identity-spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
