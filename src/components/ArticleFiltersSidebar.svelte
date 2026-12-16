<script lang="ts">
	import ArticleFiltersPanel from '@/components/ArticleFiltersPanel.svelte';
</script>

<div class="filters-sidebar">
	<ArticleFiltersPanel />
</div>

<style>
	.filters-sidebar {
		box-sizing: border-box;
		width: 100%;
		height: 100%;
		min-height: 0;
		overflow: hidden;
		padding: 1rem;
	}
</style>
