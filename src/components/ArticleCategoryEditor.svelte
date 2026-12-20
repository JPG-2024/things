<script lang="ts">
	import { onMount } from 'svelte';
	import { viewState } from '@/stores/viewStore.svelte';
	import { articleState } from '@/stores/articleStore.svelte';
	import { errorStore } from '@/stores/errorStore.svelte';
	import {
		assignCategoriesToArticle,
		getArticleByUrl,
		getArticleCategories
	} from '@/stores/webStore';
	import {
		addCategorySample,
		EMPTY_SAMPLE_TEXT_ERROR,
		normalizeSampleText,
		semanticErrorFeature
	} from '@/lib/utils/semanticEmbeddings';
	import { buildArticleDocumentText } from '@/lib/utils/categoryText';
	import { resolveArticleCategories } from '@/runners/shared/taskFactories';
	import CategoryEditor from './CategoryEditor.svelte';
	import Icon from './Icon.svelte';

	interface Props {
		articleUrl?: string | null;
		value?: string[];
	}

	let { articleUrl = null, value = [] }: Props = $props();

	let addingSampleId = $state<string | null>(null);
	let pillRepaint = $state<Record<string, number>>({});
	let feedMessage = $state<string | null>(null);
	let feedError = $state(false);
	let reclassifying = $state(false);

	function categoryLabel(id: string): string {
		return viewState.categories.find((category) => category.id === id)?.name ?? id;
	}

	function dedupeIds(ids: string[]): string[] {
		return ids.filter((id, i, arr) => arr.indexOf(id) === i);
	}

	/**
	 * Persists a selection the user made in the pills and mirrors it into the
	 * article store, which is what feeds `value` back down.
	 */
	async function handleChange(nextIds: string[]) {
		if (!articleUrl) return;
		const ids = dedupeIds(nextIds);
		try {
			await assignCategoriesToArticle({ articleUrl, categoryIds: ids });
		} catch (error) {
			console.error('Failed to assign categories to article', error);
			return;
		}
		if (articleState.isCurrent(articleUrl)) {
			articleState.setCategories(ids);
		}
	}

	/**
	 * Adds raw text (a dropped entity chip / text selection or the current
	 * article document) as a sample of the category pill. A duplicate sample is
	 * a no-op; a successful add repaints the pill label.
	 */
	async function addSample(categoryId: string, rawText: string) {
		const normalized = normalizeSampleText(rawText);
		if (!normalized.ok) {
			if (normalized.error === EMPTY_SAMPLE_TEXT_ERROR) return;
			errorStore.report(new Error(normalized.error), {
				feature: 'inference',
				userMessage: 'Failed to add the category sample',
				context: { categoryId }
			});
			return;
		}
		if (addingSampleId) return;

		addingSampleId = categoryId;
		try {
			const added = await addCategorySample(categoryId, normalized.text);
			if (added) {
				pillRepaint = {
					...pillRepaint,
					[categoryId]: (pillRepaint[categoryId] ?? 0) + 1
				};
			}
		} catch (error) {
			errorStore.report(error, {
				feature: semanticErrorFeature(error),
				userMessage: 'Failed to add the category sample',
				context: { categoryId }
			});
		} finally {
			addingSampleId = null;
		}
	}

	/** Adds the open article's `title + summary` as a category example. */
	async function handleUseArticleAsExample(categoryId: string) {
		const article = articleState.currentArticle;
		const text = buildArticleDocumentText(article.title, article.analysis?.summary ?? '');
		if (!text) {
			errorStore.report(new Error('No article text available to use as example'), {
				feature: 'inference',
				userMessage: 'No article text available to use as example',
				context: { categoryId }
			});
			return;
		}
		await addSample(categoryId, text);
	}

	/**
	 * Forces a re-classification of the article. The pipeline only classifies
	 * articles that have no categories, so this is the explicit way to
	 * recalculate them.
	 */
	async function reclassify() {
		if (!articleUrl || reclassifying) return;
		reclassifying = true;
		feedMessage = null;

		try {
			const title = articleState.currentArticle.title;
			const summary = articleState.currentArticle.analysis?.summary ?? '';
			const entities = articleState.currentArticle.analysis?.entities ?? [];
			// The article page paints the profile of the open article; read the
			// row only when it is missing (or when the editor is not on it).
			const profileId =
				(articleState.isCurrent(articleUrl) ? articleState.currentArticle.profile : null) ??
				(await getArticleByUrl(articleUrl))?.profile ??
				null;
			const { categoryIds, profileIds, classifiedIds } = await resolveArticleCategories({
				url: articleUrl,
				title,
				summary,
				entities,
				profileId
			});

			if (categoryIds.length === 0) {
				feedError = true;
				feedMessage = 'No category matched';
				return;
			}

			// The resolver already persisted the union; only paint the store.
			if (articleState.isCurrent(articleUrl)) {
				articleState.setCategories(categoryIds);
			}
			feedError = false;
			feedMessage =
				classifiedIds.length > 0
					? `Recalculated: ${categoryIds.map(categoryLabel).join(', ')}`
					: profileIds.length > 0
						? `No match — inherited from profile: ${categoryIds.map(categoryLabel).join(', ')}`
						: 'No category matched';
		} catch (error) {
			feedError = true;
			feedMessage = error instanceof Error ? error.message : 'Failed to recalculate';
			// The profile ids may already be persisted even when the classifier
			// failed: repaint the pills from the store so they stay truthful.
			try {
				const persisted = await getArticleCategories(articleUrl);
				if (persisted.length > 0 && articleState.isCurrent(articleUrl)) {
					articleState.setCategories(persisted);
				}
			} catch {
				// Best effort: the error above is the one to surface.
			}
		} finally {
			reclassifying = false;
		}
	}

	onMount(() => {
		// Load the persisted categories when the caller did not provide them.
		if (!articleUrl) return;
		void getArticleCategories(articleUrl).then((ids) => {
			if (ids.length === 0) return;
			if ((value ?? []).length > 0) return;
			if (articleState.isCurrent(articleUrl)) {
				articleState.setCategories(ids);
			}
		});
	});
</script>

<div class="article-category-editor">
	<CategoryEditor {value} onChange={handleChange} onDropText={addSample} {pillRepaint}>
		{#snippet pillActions(id: string)}
			<button
				type="button"
				class="example-btn"
				onclick={() => void handleUseArticleAsExample(id)}
				disabled={addingSampleId !== null}
				aria-label="Use this article as example for {categoryLabel(id)}"
			>
				{#if addingSampleId === id}
					<Icon name="LoaderCircle" size={14} class="spin" />
				{:else}
					<Icon
						name="FilePlus"
						size={14}
						tooltipProps={{ content: 'Use this article as example' }}
					/>
				{/if}
			</button>
		{/snippet}
		{#snippet trailingActions()}
			<button
				type="button"
				class="reclassify-btn"
				onclick={() => void reclassify()}
				disabled={reclassifying}
				aria-label="Recalculate the category of this article"
			>
				{#if reclassifying}
					<Icon name="LoaderCircle" size={14} />
				{:else}
					<Icon name="RefreshCcw" size={14} tooltipProps={{ content: 'recalculate category' }} />
				{/if}
				{#if feedMessage}
					<div class="feed-status" class:feed-error={feedError}>{feedMessage}</div>
				{/if}
			</button>
		{/snippet}
	</CategoryEditor>
</div>

<style>
	.article-category-editor {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}

	.example-btn {
		opacity: 0.55;
		transition: opacity 0.15s;
		cursor: pointer;
		border: none;
		background: none;
		padding: 0 0.15rem;
		color: var(--primary-color);
		line-height: 1;
		display: inline-flex;
		align-items: center;
	}

	.example-btn:hover:not(:disabled) {
		opacity: 1;
	}

	.example-btn:disabled {
		cursor: default;
		opacity: 0.3;
	}

	.reclassify-btn {
		opacity: 0.55;
		transition: opacity 0.15s;
		cursor: pointer;
		border: none;
		background: none;
		padding: 0 0.2rem;
		color: var(--primary-color);
		line-height: 1;
		display: inline-flex;
		align-items: center;
	}

	.reclassify-btn:hover:not(:disabled) {
		opacity: 1;
	}

	.reclassify-btn:disabled {
		cursor: default;
		opacity: 0.3;
	}

	.feed-status {
		font-size: 0.72rem;
		margin-left: 20px;
		color: var(--primary-color);
	}

	.feed-status.feed-error {
		color: rgb(255, 140, 109);
		opacity: 0.9;
	}

	.article-category-editor :global(.spin) {
		animation: category-spin 0.8s linear infinite;
	}

	@keyframes category-spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
