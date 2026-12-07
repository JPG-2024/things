<script lang="ts">
	interface Props {
		title: string | null;
	}

	let { title }: Props = $props();
</script>

<div class="article-title">
	<span>{title}</span>
</div>

<style>
	.article-title {
		font-family: var(--font-secondary);
		line-height: 1.4;
		text-align: left;
		font-size: var(--font-size-article-title);
		flex: 1;
		min-width: 0;
		height: 100%;
		font-weight: bold;
	}
</style>
