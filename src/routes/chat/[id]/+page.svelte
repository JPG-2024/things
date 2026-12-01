<script lang="ts">
	import ChatView from '@/components/ChatView.svelte';
	import { navigateBack } from '@/stores/navigationHistory.svelte';

	let { data }: { data: { id: string } } = $props();

	const exit = () => void navigateBack();
</script>

<svelte:head>
	<title>Chat</title>
</svelte:head>

<div class="chat-page">
	<ChatView id={data.id} onExit={exit} />
</div>

<style>
	.chat-page {
		display: flex;
		flex: 1;
		flex-direction: column;
		width: 100%;
		min-height: 0;
	}
</style>
