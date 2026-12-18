<script lang="ts">
	import { articleState } from '@/stores/articleStore.svelte';
	import { viewState } from '@/stores/viewStore.svelte';
	import { markArticleAsViewed } from '@/stores/webStore';
	import { createBackHotkey, navigateBack } from '@/stores/navigationHistory.svelte';
	import { createHotkey } from '@tanstack/svelte-hotkeys';
	import { playerStore } from '@/stores/playerStore.svelte';
	import { isYouTubeUrl } from '@/lib/utils/youtube/helpers';
	import Icon from './Icon.svelte';
	import type { Snippet } from 'svelte';

	interface Props {
		headerContent?: Snippet | null;
		contentSnippet?: Snippet;
	}

	const { headerContent, contentSnippet }: Props = $props();

	// ArrowLeft returns to the route this post was opened from.
	createBackHotkey();

	const articleUrl = $derived(articleState.currentArticle.url);
	const hasVideo = $derived(isYouTubeUrl(articleUrl));

	function playArticleVideo(): void {
		const url = articleUrl;
		if (!url || !isYouTubeUrl(url)) return;
		if (playerStore.active?.url === url) {
			if (playerStore.minimized) playerStore.restore();
			return;
		}
		playerStore.openFromUrl(url, articleState.currentArticle.thumbnailSrc);
	}

	createHotkey(
		'Enter',
		() => playArticleVideo(),
		() => ({
			enabled: hasVideo && !viewState.overlayOpen,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	function handleBack(): void {
		void navigateBack();
	}

	/**
	 * Scrolls the layout scroll container (`main#layout-main`, the one that
	 * survives route changes) back to the top.
	 */
	function scrollToTop(): void {
		document.getElementById('layout-main')?.scrollTo({ top: 0 });
	}

	// Opening an article starts from the top: the layout `main` is reused
	// between routes, so the old position would leak into the next article.
	$effect(() => {
		void articleState.currentArticle.url;
		scrollToTop();
	});

	// A finished run also lands on top: the analysis (and its title) just
	// replaced what was on screen. `loaded` only rises when a full process
	// ends — never on plain opens of cached articles — the same signal the
	// title reveal uses.
	$effect(() => {
		if (!viewState.loaded) return;
		scrollToTop();
	});

	$effect(() => {
		return () => {
			if (viewState.url) {
				void markArticleAsViewed(viewState.url);
			}
		};
	});
</script>

<article>
	<button type="button" class="back-button" onclick={handleBack} aria-label="Go back">
		<Icon name="ArrowLeft" color="var(--primary-color)" size={28} />
	</button>

	<div class="header">
		{#if headerContent}
			{@render headerContent()}
		{/if}
	</div>

	{#if contentSnippet}
		{@render contentSnippet()}
	{/if}
</article>

<style>
	.back-button {
		all: unset;
		position: fixed;
		top: 1rem;
		left: 1rem;
		z-index: 10;
		cursor: pointer;
		padding: 5px;
		line-height: 1;
	}

	.back-button:hover {
		background-color: var(--hover-bg);
	}

	article {
		display: flex;
		flex-direction: column;
		/* justify-content: center; */
		align-items: flex-start;
		gap: 0.2em;
		box-sizing: border-box;
		width: 100%;
		margin: 0 auto;
		margin-bottom: 30px;
		background-image: linear-gradient(
			-30deg,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--primary-color) 9%, black)
		);
	}

	.header {
		display: flex;
		flex-direction: column;
		gap: 15px;
		width: 100%;
	}
</style>
