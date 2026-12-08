import { downloadImageUrl, getMediaSrc } from '@/lib/utils/files';

export interface DownloadedFavicon {
	fileName: string;
	src: string;
}

/** Google's on-the-fly favicon URL: paints immediately while the local copy downloads. */
export function faviconSrcForDomain(domainUrl: string): string {
	return `https://www.google.com/s2/favicons?sz=64&domain=${domainUrl}`;
}

export async function downloadFavicon(domainUrl: string): Promise<DownloadedFavicon | null> {
	try {
		const { fileName } = await downloadImageUrl(faviconSrcForDomain(domainUrl));
		const src = await getMediaSrc(fileName);
		return { fileName, src };
	} catch (error) {
		console.error('Failed to download favicon:', error);
		return null;
	}
}
