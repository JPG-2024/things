<script lang="ts">
	import type { RawSearchMatch } from '@/stores/viewStore.svelte';

	interface Props {
		match?: RawSearchMatch;
		/**
		 * Raw text with `«...»` match markers (agent snippets embed the match
		 * this way). Rendered with the same styles as `match`; lines without
		 * markers (or plain text like model briefs) show without a mark.
		 */
		text?: string;
	}

	let { match, text }: Props = $props();

	interface SnippetLine {
		before: string;
		matchText: string;
		after: string;
		/** False when the line carried no markers: nothing to highlight. */
		marked: boolean;
	}

	// One match per line: grouped snippets arrive as `"pattern": before«match»after`
	// rows, and a single-line snippet may also hold several «» pairs — the first
	// pair wins, matching how the search path shows one match per row.
	const lines = $derived.by<SnippetLine[]>(() => {
		if (match) {
			return [
				{ before: match.before, matchText: match.matchText, after: match.after, marked: true }
			];
		}
		if (!text) return [];
		return text
			.split('\n')
			.filter((line) => line.trim().length > 0)
			.map((line) => {
				const start = line.indexOf('«');
				const end = start === -1 ? -1 : line.indexOf('»', start + 1);
				if (start === -1 || end === -1) {
					return { before: line, matchText: '', after: '', marked: false };
				}
				return {
					before: line.slice(0, start),
					matchText: line.slice(start + 1, end),
					after: line.slice(end + 1),
					marked: true
				};
			});
	});
</script>

{#each lines as line, i (i)}
	<div class="article-match-snippet">
		<span class="snippet-context">{line.before}</span>{#if line.marked}<mark>{line.matchText}</mark
			>{/if}<span class="snippet-context">{line.after}</span>
	</div>
{/each}

<style>
	.article-match-snippet {
		font-family: var(--font-secondary);
		font-size: 0.8rem;
		padding: 0.25rem 0;
		line-height: 1.5rem;
		padding: 0 1rem;
		color: var(--gray-500);
	}

	.article-match-snippet mark {
		background: white;
		color: black;
		border-radius: 2px;
		padding: 0 10px;
	}
</style>
