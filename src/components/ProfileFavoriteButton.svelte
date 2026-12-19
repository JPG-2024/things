<script lang="ts">
	import { getProfile } from '@/stores/webStore';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import FavoriteStar from './FavoriteStar.svelte';

	let {
		profileId,
		size = 24,
		className = ''
	}: {
		profileId: string;
		size?: number;
		className?: string;
	} = $props();

	let favorite = $state(false);
	let favoriteRequestId = 0;

	$effect(() => {
		const currentId = profileId;
		const requestId = ++favoriteRequestId;
		favorite = false;
		if (!currentId) return;
		void getProfile(currentId).then((record) => {
			if (requestId !== favoriteRequestId) return;
			favorite = record?.favorite ?? false;
		});
	});

	async function toggleFavorite(): Promise<void> {
		if (!profileId) return;
		const next = !favorite;
		const saved = await articleCacheStore.setProfileFavorite(profileId, next);
		if (saved) favorite = next;
	}
</script>

<FavoriteStar {favorite} onToggle={toggleFavorite} {size} {className} />
