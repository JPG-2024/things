<script lang="ts">
	import { viewState } from '@/stores/viewStore.svelte';
	import { setCategoryFavorite } from '@/stores/webStore';
	import FavoriteStar from './FavoriteStar.svelte';

	let {
		categoryId,
		size = 24,
		className = ''
	}: { categoryId: string; size?: number; className?: string } = $props();

	let favorite = $derived(
		viewState.categories.find((category) => category.id === categoryId)?.favorite ?? false
	);

	async function toggleFavorite(): Promise<void> {
		if (!categoryId) return;
		const next = !favorite;
		const saved = await setCategoryFavorite(categoryId, next);
		if (!saved) return;
		viewState.categories = viewState.categories.map((category) =>
			category.id === categoryId
				? { ...category, favorite: next, favoritedAt: next ? Date.now() : null }
				: category
		);
	}
</script>

<FavoriteStar {favorite} onToggle={toggleFavorite} {size} {className} />
