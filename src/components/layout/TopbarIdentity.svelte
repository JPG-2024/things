<script lang="ts">
	import Icon from '@/components/Icon.svelte';
	import ProfileThumb from '@/components/ProfileThumb.svelte';
	import TopbarBack from '@/components/layout/TopbarBack.svelte';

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
	}

	let { name, thumbSrc, profileId = null, fallbackIcon, iconName, onBack }: Props = $props();
</script>

<div class="topbar-identity">
	<TopbarBack {onBack} />
	{#if name}
		<div class="identity">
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
			<span class="name">{name}</span>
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
</style>
