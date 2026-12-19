<script lang="ts">
	import Button from '@/components/inputs/Button.component.svelte';
	import { globalShortcutStore } from '@/stores/globalShortcutStore.svelte';
	import {
		GLOBAL_CAPTURE_ONLY_TRIGGER_LABEL,
		GLOBAL_CLIPBOARD_TRIGGER_LABEL
	} from '@/lib/utils/clipboard';

	async function refresh(): Promise<void> {
		await Promise.all([globalShortcutStore.probe(), globalShortcutStore.probeCapture()]);
	}

	async function register(): Promise<void> {
		await globalShortcutStore.register();
		await globalShortcutStore.probeCapture();
	}

	async function registerCapture(): Promise<void> {
		await globalShortcutStore.registerCapture();
		await globalShortcutStore.probe();
	}
</script>

<div class="global-shortcut">
	<div class="shortcut-row">
		<span class="status-label">Clipboard shortcut ({GLOBAL_CLIPBOARD_TRIGGER_LABEL})</span>
		<span class="status" class:bound={globalShortcutStore.bound}>
			{#if !globalShortcutStore.supported}
				Unavailable on this platform
			{:else if globalShortcutStore.bound}
				Bound to {globalShortcutStore.trigger ?? 'the configured key'}
			{:else}
				Not bound
			{/if}
		</span>
		<Button
			onClick={() => void register()}
			disabled={globalShortcutStore.busy || !globalShortcutStore.supported}
		>
			{globalShortcutStore.bound ? 'Re-register' : 'Register'}
		</Button>
	</div>
	{#if globalShortcutStore.error}
		<p class="error">{globalShortcutStore.error}</p>
	{/if}

	<div class="shortcut-row">
		<span class="status-label">Capture links ({GLOBAL_CAPTURE_ONLY_TRIGGER_LABEL})</span>
		<span class="status" class:bound={globalShortcutStore.captureBound}>
			{#if !globalShortcutStore.supported}
				Unavailable on this platform
			{:else if globalShortcutStore.captureBound}
				Bound to {globalShortcutStore.captureTrigger ?? 'the configured key'}
			{:else}
				Not bound
			{/if}
		</span>
		<Button
			onClick={() => void registerCapture()}
			disabled={globalShortcutStore.captureBusy || !globalShortcutStore.supported}
		>
			{globalShortcutStore.captureBound ? 'Re-register' : 'Register'}
		</Button>
	</div>
	{#if globalShortcutStore.captureError}
		<p class="error">{globalShortcutStore.captureError}</p>
	{/if}

	<div class="actions">
		<Button
			onClick={() => void refresh()}
			disabled={globalShortcutStore.busy || globalShortcutStore.captureBusy}
		>
			Refresh
		</Button>
	</div>
</div>

<style>
	.global-shortcut {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		font-size: 0.85rem;
	}

	.shortcut-row {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-wrap: wrap;
	}

	.status-label {
		color: var(--gray-300);
	}

	.status {
		color: var(--gray-200);
	}

	.status.bound {
		color: var(--primary-color);
	}

	.error {
		margin: 0;
		color: #ff8a8a;
		word-break: break-word;
	}

	.actions {
		display: flex;
		gap: 0.5rem;
	}
</style>
