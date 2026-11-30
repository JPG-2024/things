<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import Icon from '@/components/Icon.svelte';
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import ProfileThumb from '@/components/ProfileThumb.svelte';
	import ReasoningPanel from '@/components/ReasoningPanel.component.svelte';
	import type { AgentArticle } from '@/runners/agent/loop';
	import { urlRouter } from '@/lib/urlRouter/urlRouter';
	import { viewState } from '@/stores/viewStore.svelte';
	import { getArticleThumbnailByUrl } from '@/stores/webStore';

	let {
		articles,
		reasoningByArticle = {}
	}: { articles: AgentArticle[]; reasoningByArticle?: Record<string, string> } = $props();

	let thumbnails = $state<Record<string, string | null>>({});

	const urls = $derived(articles.map((article) => article.url));

	$effect(() => {
		const current = urls;
		untrack(() => {
			const pending = current.filter((url) => !(url in thumbnails));
			if (pending.length === 0) return;
			void Promise.all(
				pending.map(async (url) => [url, await getArticleThumbnailByUrl(url)] as const)
			).then((entries) => {
				thumbnails = { ...thumbnails, ...Object.fromEntries(entries) };
			});
		});
	});

	function reasoningFor(article: AgentArticle): string {
		return reasoningByArticle[article.url] || article.reasoning || '';
	}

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
			<div class="article-brief" class:article-brief--snippet={!article.brief}>
				{#if reasoningFor(article)}
					<ReasoningPanel reasoning={reasoningFor(article)} />
				{/if}
				<MarkdownRenderer content={article.brief ?? article.snippet} fontSize={0.72} />
				<div class="article-brief__source">
					<span class="article-brief__index">{index + 1}</span>
					{#if thumbnails[article.url]}
						<ProfileThumb
							src={thumbnails[article.url]}
							alt={article.title ?? article.url}
							tooltip={article.title ?? article.url}
							size={28}
							shape="rounded"
							onClick={() => navigateToArticle(article.url, article.profileId)}
						/>
					{:else}
						<Icon
							name="FileText"
							size={20}
							onClick={() => navigateToArticle(article.url, article.profileId)}
							tooltipProps={{ content: article.title ?? article.url }}
						/>
					{/if}
					<span class="article-brief__title">{article.title ?? article.url}</span>
				</div>
			</div>
		{/each}
	</div>
{/if}

<style>
	.article-briefs {
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}

	.article-brief {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 0.5rem 0.6rem;
		border-left: 2px solid color-mix(in srgb, var(--primary-color) 40%, transparent);
		background: rgba(255, 255, 255, 0.03);
	}

	.article-brief--snippet {
		border-left-color: var(--gray-500);
		opacity: 0.75;
	}

	.article-brief__source {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		min-width: 0;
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
		color: var(--primary-color);
		flex-shrink: 0;
	}

	.article-brief__title {
		font-size: 0.7rem;
		color: var(--primary-color);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
