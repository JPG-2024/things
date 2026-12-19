import { invoke } from '@tauri-apps/api/core';
import { viewState } from '@/stores/viewStore.svelte';

/**
 * State of both OS-global shortcuts.
 *
 * The desktop owns the bindings: this store only mirrors them so the banner
 * and the settings panel can show whether each shortcut is active and which key
 * the user actually assigned (the portal lets them rebind it). Both bindings
 * live in one portal session on the Rust side.
 */
class GlobalShortcutStore {
	/** Whether this build/platform can register global shortcuts at all. */
	supported = $state(false);

	/** Clipboard-read shortcut. */
	bound = $state(false);
	trigger = $state<string | null>(null);
	error = $state<string | null>(null);
	busy = $state(false);

	/** One-shot capture shortcut. */
	captureBound = $state(false);
	captureTrigger = $state<string | null>(null);
	captureError = $state<string | null>(null);
	captureBusy = $state(false);

	private applyTrigger(trigger: string | null, capture = false): void {
		if (capture) {
			this.captureBound = trigger !== null;
			this.captureTrigger = trigger;
			this.captureError = null;
		} else {
			this.bound = trigger !== null;
			this.trigger = trigger;
			this.error = null;
		}
		if (trigger !== null) {
			viewState.globalShortcutConsented = true;
		}
	}

	private async readSupported(): Promise<boolean> {
		this.supported = await invoke<boolean>('global_shortcut_supported');
		return this.supported;
	}

	/** Reuses an existing binding without ever opening a dialog. */
	async probe(): Promise<boolean> {
		this.busy = true;
		try {
			if (!(await this.readSupported())) return false;
			this.applyTrigger(await invoke<string | null>('probe_global_shortcut'));
			return this.bound;
		} catch (error) {
			this.error = String(error);
			return false;
		} finally {
			this.busy = false;
		}
	}

	/** Binds the shortcuts. The first call may open the desktop dialog. */
	async register(): Promise<boolean> {
		this.busy = true;
		this.error = null;
		try {
			if (!(await this.readSupported())) return false;
			this.applyTrigger(await invoke<string | null>('register_global_shortcut'));
			return this.bound;
		} catch (error) {
			this.error = String(error);
			return false;
		} finally {
			this.busy = false;
		}
	}

	async probeCapture(): Promise<boolean> {
		this.captureBusy = true;
		try {
			if (!(await this.readSupported())) return false;
			this.applyTrigger(await invoke<string | null>('probe_capture_only_shortcut'), true);
			return this.captureBound;
		} catch (error) {
			this.captureError = String(error);
			return false;
		} finally {
			this.captureBusy = false;
		}
	}

	async registerCapture(): Promise<boolean> {
		this.captureBusy = true;
		this.captureError = null;
		try {
			if (!(await this.readSupported())) return false;
			this.applyTrigger(await invoke<string | null>('register_capture_only_shortcut'), true);
			return this.captureBound;
		} catch (error) {
			this.captureError = String(error);
			return false;
		} finally {
			this.captureBusy = false;
		}
	}
}

export const globalShortcutStore = new GlobalShortcutStore();
