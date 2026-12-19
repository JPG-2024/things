<script lang="ts">
	import Icon from '@/components/Icon.svelte';
	import { navigateBack } from '@/stores/navigationHistory.svelte';

	interface Props {
		onBack?: () => void;
		size?: number;
	}

	let { onBack, size = 28 }: Props = $props();

	function handleBack() {
		if (onBack) {
			onBack();
		} else {
			void navigateBack();
		}
	}
</script>

<Icon
	name="ArrowLeft"
	color="var(--primary-color)"
	{size}
	onClick={handleBack}
	ariaLabel="Go back"
	tooltipProps={{ content: 'back' }}
/>
