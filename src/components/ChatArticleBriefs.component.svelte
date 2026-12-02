<script lang="ts">
	import { goto } from '$app/navigation';
	import ArticleMatchSnippet from '@/components/ArticleItem/ArticleMatchSnippet.svelte';
	import Icon from '@/components/Icon.svelte';
	import ProfileThumb from '@/components/ProfileThumb.svelte';
	import type { AgentArticle } from '@/runners/agent/loop';
	import { urlRouter } from '@/lib/urlRouter/urlRouter';
	import { viewState } from '@/stores/viewStore.svelte';
	import { getArticleThumbnailByUrl } from '@/stores/webStore';

	let { articles }: { articles: AgentArticle[] } = $props();

	let thumbnails = $state<Record<string, string | null>>({});

	const urls = $derived(articles.map((article) => article.url));

	$effect(() => {
		const current = urls;
		const pending = current.filter((url) => !(url in thumbnails));
		if (pending.length === 0) return;
		void Promise.all(
			pending.map(async (url) => [url, await getArticleThumbnailByUrl(url)] as const)
		).then((entries) => {
			thumbnails = { ...thumbnails, ...Object.fromEntries(entries) };
		});
	});

	async function navigateToArticle(url: string, profileId?: string | null) {
		if (profileId) viewState.currentProfileId = profileId;
		urlRouter(url);
		if (url.startsWith('raw-')) goto(`/raw/${url}`);
		else goto(`/youtube/${encodeURIComponent(url)}`);
	}
</script>

{#if articles.length > 0}
	<div class="article-briefs">
		{#each articles as article, index (article.url)}
			<div class="article-brief">
				{#if thumbnails[article.url]}
					<!-- Decorative: the wrapper button owns navigation, so no nested
						     interactive elements. -->
					<ProfileThumb
						src={thumbnails[article.url]}
						alt={article.title ?? article.url}
						size={80}
						shape="rounded"
						decorative
					/>
				{:else}
					<Icon name="FileText" size={18} />
				{/if}
				<div class="article-brief-source_container">
					<button
						type="button"
						class="article-brief__source"
						title={article.title ?? article.url}
						onclick={() => navigateToArticle(article.url, article.profileId)}
					>
						<span class="article-brief__index">{index + 1}</span>
						<span class="article-brief__title">{article.title ?? article.url}</span>
					</button>
					<ArticleMatchSnippet text={article.brief ?? article.snippet} />
				</div>
			</div>
		{/each}
	</div>
{/if}

<style>
	.article-briefs {
		display: flex;
		flex-direction: column;
		gap: 2rem;
		margin: 4rem 0;
	}

	.article-brief {
		display: flex;
	}

	.article-brief-source_container {
		display: flex;
		flex-direction: column;
		justify-content: center;
	}

	.article-brief__source {
		all: unset;
		display: flex;

		align-items: center;
		gap: 0.45rem;
		width: 100%;
		padding: 0.25rem 0.75rem;
		cursor: pointer;
		color: var(--primary-color);
		font-size: 0.7rem;
	}

	.article-brief__source:hover {
		background: rgba(255, 255, 255, 0.04);
	}

	.article-brief__index {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 1.1rem;
		height: 1.1rem;
		padding: 0 0.2rem;
		border-radius: var(--radius-sm);
		background: rgba(255, 255, 255, 0.1);
		font-size: 0.65rem;
		flex-shrink: 0;
	}

	.article-brief__title {
		flex: 1;
		color: var(--primary-color);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
