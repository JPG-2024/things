import { redirect } from '@sveltejs/kit';

// SPA mode: dynamic routes must not be prerendered at build time.
export const prerender = false;

export function load({ params }: { params: { id: string } }) {
	const id = params.id;
	if (!/^[a-z0-9-]{1,64}$/.test(id)) redirect(307, '/chat/default');
	return { id };
}
