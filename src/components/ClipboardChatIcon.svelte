<script lang="ts">
	import { createHotkey, type RegisterableHotkey } from '@tanstack/svelte-hotkeys';
	import Icon from '@/components/Icon.svelte';
	import { readClipboardText } from '@/lib/utils/clipboard';
	import { launchChat } from '@/lib/utils/chatLauncher';
	import { errorStore } from '@/stores/errorStore.svelte';
	import { viewState } from '@/stores/viewStore.svelte';

	type Props = {
		icon: string;
		systemPrompt: string;
		userPrompt: string;
		tooltip?: string;
		ariaLabel?: string;
		contextLabel?: string;
		size?: number;
		disabled?: boolean;
		minChars?: number;
		hotkey?: RegisterableHotkey;
	};

	let {
		icon,
		systemPrompt,
		userPrompt,
		tooltip = 'explain clipboard',
		ariaLabel,
		contextLabel = 'clipboard',
		size = undefined,
		disabled = false,
		minChars = 1,
		hotkey = undefined
	}: Props = $props();

	/** Guards a second click while the clipboard read is in flight. */
	let busy = $state(false);

	async function handleActivate(): Promise<void> {
		if (disabled || busy) return;
		busy = true;
		try {
			const text = ((await readClipboardText()) ?? '').trim();
			if (text.length < minChars) {
				errorStore.report(new Error('Clipboard is empty or too short'), {
					feature: 'ui',
					userMessage: 'The clipboard has no text to explain',
					level: 'warn',
					context: { minChars: String(minChars) }
				});
				return;
			}

			launchChat({
				prompt: userPrompt,
				systemPrompt,
				context: { label: contextLabel, text }
			});
		} catch (error) {
			errorStore.report(error, {
				feature: 'ui',
				userMessage: 'Could not read the clipboard'
			});
		} finally {
			busy = false;
		}
	}

	// `createHotkey` needs a registerable key even when this instance has no
	// shortcut: an always-disabled placeholder keeps the call unconditional.
	createHotkey(
		() => hotkey ?? 'F12',
		() => void handleActivate(),
		() => ({
			enabled: !!hotkey && !disabled && !viewState.overlayOpen,
			ignoreInputs: true,
			preventDefault: true,
			stopPropagation: true
		})
	);
</script>

<Icon
	name={icon}
	{size}
	onClick={() => void handleActivate()}
	{disabled}
	ariaLabel={ariaLabel ?? tooltip}
	tooltipProps={{ content: tooltip }}
/>
