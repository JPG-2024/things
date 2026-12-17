<script lang="ts">
	import { onDestroy } from 'svelte';
	import Icon from '@/components/Icon.svelte';
	import ProfileThumb from '@/components/ProfileThumb.svelte';
	import FavoriteStar from '@/components/FavoriteStar.svelte';
	import { openProfile } from '@/lib/utils/url';
	import type { ItemTransition } from '@/lib/utils/itemTransitions';
	import { createRowListNavigation } from '@/lib/utils/rowListNavigation.svelte';
	import type { ArticleProfile } from '@/stores/webStore';
	import { viewState } from '@/stores/viewStore.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';

	const ROW_HEIGHT = 60;
	const AVATAR_SIZE = 44;

	interface Props {
		items: ArticleProfile[];
		itemTransition: ItemTransition;
		hasMore?: boolean;
		loading?: boolean;
		onLoadMore?: () => void | Promise<void>;
	}

	let {
		items,
		itemTransition,
		hasMore = false,
		loading = false,
		onLoadMore = undefined
	}: Props = $props();

	// Mirror items after mount so the keyed {#each} sees them as added, matching
	// ArticleList/ProfileList's transition behavior.
	// eslint-disable-next-line svelte/prefer-writable-derived
	let renderedItems = $state<ArticleProfile[]>([]);

	$effect(() => {
		renderedItems = items;
	});

	let listEl = $state<HTMLDivElement>();
	let activeHoveredProfileId: string | null = null;

	function clearActiveHover() {
		if (activeHoveredProfileId !== null && viewState.hoveredProfileId === activeHoveredProfileId) {
			viewState.hoveredProfileId = null;
			viewState.hoveredProfileName = null;
		}
		activeHoveredProfileId = null;
	}

	function handleSelectionChange(profile: ArticleProfile | null) {
		if (!profile) {
			clearActiveHover();
			return;
		}
		activeHoveredProfileId = profile.id;
		viewState.hoveredProfileId = profile.id;
		viewState.hoveredProfileName = profile.name;
	}

	function handleRowHoverEnter(profile: ArticleProfile) {
		viewState.hoveredProfileId = profile.id;
		viewState.hoveredProfileName = profile.name;
	}

	function handleRowHoverLeave(profile: ArticleProfile) {
		if (viewState.hoveredProfileId !== profile.id) return;
		viewState.hoveredProfileId = null;
		viewState.hoveredProfileName = null;
	}

	function handleOpen(profile: ArticleProfile) {
		void openProfile(profile.id);
	}

	function isFavorite(profile: ArticleProfile): boolean {
		return profile.favorite === true || profile.favoritedAt != null;
	}

	async function handleToggleFavorite(profile: ArticleProfile) {
		await articleCacheStore.setProfileFavorite(profile.id, !isFavorite(profile));
	}

	const rowNavigation = createRowListNavigation({
		items: () => renderedItems,
		keyOf: (profile) => profile.id,
		isEnabled: () => !viewState.overlayOpen,
		getContainer: () => listEl,
		onActivate: handleOpen,
		onSelectionChange: handleSelectionChange,
		hasMore: () => hasMore,
		loading: () => loading,
		onLoadMore: () => onLoadMore?.()
	});

	onDestroy(() => {
		if (
			viewState.hoveredProfileId !== null &&
			renderedItems.some((profile) => profile.id === viewState.hoveredProfileId)
		) {
			viewState.hoveredProfileId = null;
			viewState.hoveredProfileName = null;
		}
	});
</script>

<div
	class="profile-row-list"
	bind:this={listEl}
	style="--article-row-height: {ROW_HEIGHT}px; --profile-row-avatar-size: {AVATAR_SIZE}px"
>
	{#each renderedItems as profile (profile.id)}
		<div class="profile-row-list__item" in:itemTransition out:itemTransition>
			<div
				class="profile-row-list__cell"
				class:active={rowNavigation.activeKey === profile.id}
				data-cell-key={profile.id}
			>
				<button
					type="button"
					class="profile-row-list__button"
					onclick={() => handleOpen(profile)}
					onmouseenter={() => handleRowHoverEnter(profile)}
					onmouseleave={() => handleRowHoverLeave(profile)}
					aria-label={`Open ${profile.name}`}
				>
					{#if profile.profilePictureSrc}
						<ProfileThumb
							src={profile.profilePictureSrc}
							tooltip={profile.name}
							profileId={profile.id}
							size={AVATAR_SIZE}
						/>
					{:else}
						<span class="profile-row-list__avatar-fallback" aria-hidden="true">
							<Icon name="User" size={20} color="var(--bg-color)" />
						</span>
					{/if}
					<span class="profile-row-list__title">{profile.name}</span>
				</button>
				<span class="profile-row-list__star" class:favorite={isFavorite(profile)}>
					<FavoriteStar
						favorite={isFavorite(profile)}
						onToggle={() => void handleToggleFavorite(profile)}
						size={16}
					/>
				</span>
			</div>
		</div>
	{/each}
</div>

<style>
	.profile-row-list {
		display: flex;
		flex-direction: column;
		row-gap: 1rem;
		padding: 2rem 4rem;
		width: 100%;
		box-sizing: border-box;
	}

	.profile-row-list__item {
		min-width: 0;
		height: var(--article-row-height);
	}

	.profile-row-list__cell {
		position: relative;
		min-width: 0;
		height: 100%;
		transition: transform 60ms ease-out;
	}

	.profile-row-list__cell.active {
		background: var(--article-selected-gradient);
		color: white;
	}

	.profile-row-list__button {
		all: unset;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		height: 100%;
		min-width: 0;
		padding-right: 2.5rem;
		cursor: pointer;
		color: inherit;
	}

	.profile-row-list__button:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 2px;
	}

	.profile-row-list__title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		padding: 0 1rem;
		font-size: var(--font-size-article-title);
		font-weight: bold;
		line-height: 1.4;
		text-align: left;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.profile-row-list__avatar-fallback {
		display: inline-flex;
		flex: 0 0 auto;
		align-items: center;
		justify-content: center;
		width: var(--profile-row-avatar-size);
		height: var(--profile-row-avatar-size);
		border-radius: var(--radius-md);
		background: rgba(255, 255, 255, 0.08);
		overflow: hidden;
	}

	.profile-row-list__star {
		position: absolute;
		top: 50%;
		right: 0.75rem;
		z-index: 2;
		display: flex;
		align-items: center;
		justify-content: center;
		transform: translateY(-50%);
		opacity: 0;
		transition: opacity 0.15s;
	}

	.profile-row-list__cell:hover .profile-row-list__star,
	.profile-row-list__star.favorite,
	.profile-row-list__star:focus-within {
		opacity: 1;
	}

	@media (prefers-reduced-motion: reduce) {
		.profile-row-list__cell {
			transition: none;
		}
	}
</style>
