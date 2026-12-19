<script lang="ts">
	import { getArticleByUrl } from '@/stores/webStore';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import FavoriteStar from './FavoriteStar.svelte';

	interface Props {
		url: string | null;
		/** Non-interactive marker (stack piles): a span instead of a button, so it
		     can live inside a clickable card without nesting buttons. */
		marker?: boolean;
		/** Known favorite state; skips the per-url fetch when provided (marker). */
		favorite?: boolean;
	}

	let { url, marker = false, favorite: favoriteKnown = undefined }: Props = $props();

	let fetchedFavorite = $state(false);
	let favorite = $derived(favoriteKnown ?? fetchedFavorite);
	let favoriteRequestId = 0;

	$effect(() => {
		if (favoriteKnown !== undefined) return;
		const currentUrl = url;
		const requestId = ++favoriteRequestId;
		fetchedFavorite = false;
		if (!currentUrl) return;
		void getArticleByUrl(currentUrl).then((record) => {
			if (requestId !== favoriteRequestId) return;
			fetchedFavorite = record?.favorite ?? false;
		});
	});

	async function toggleFavorite(): Promise<void> {
		if (!url) return;
		const next = !favorite;
		const saved = await articleCacheStore.setArticleFavorite(url, next);
		if (saved) fetchedFavorite = next;
	}
</script>

<!-- Button mode inherits the size from the article toolbar's
     toolbar-icon-size context; marker stacks keep their 16px star. -->
<FavoriteStar {marker} size={marker ? 16 : undefined} {favorite} onToggle={toggleFavorite} />
