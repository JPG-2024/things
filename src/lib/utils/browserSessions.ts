import { invoke } from '@tauri-apps/api/core';

export interface BrowserSessionSite {
	id: string;
	name: string;
}

/** Mirror of `LOGIN_SITES` in `src-tauri/src/browser_session.rs`. */
export const BROWSER_SESSION_SITES: BrowserSessionSite[] = [{ id: 'youtube', name: 'YouTube' }];

/**
 * Opens a visible Chromium on the app profile and resolves once the site's
 * sign-in probe passes (or the backend budget runs out). The window is closed
 * by the backend; nothing else to clean up here.
 */
export function loginBrowserSession(siteId: string): Promise<void> {
	return invoke('web_login', { siteId });
}

/** On-demand check; `false` is a valid answer ("no session"), not an error. */
export function getBrowserSessionStatus(siteId: string): Promise<boolean> {
	return invoke<boolean>('web_session_status', { siteId });
}
