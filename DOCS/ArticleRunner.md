# Article Runner Guide

## Overview

The Article Runner is the **only** orchestrator of the app. It runs one
linear pipeline per article:

```
source → raw → article → analysis → title → category → embeddings
```

There is no task graph, no workflow stack and no template system: an article
is either analysed or it is not, and the analysis is persisted in two places
(`web_articles.summary` + `web_articles.analysis_divisor`, and one
`article_windows` row per window).

---

## The pieces

| Module                                 | Responsibility                                                  |
| -------------------------------------- | --------------------------------------------------------------- |
| `src/runners/articleSources.ts`        | The three extractors (`web`, `youtube`, `raw`)                  |
| `src/runners/articleRunner.ts`         | The pipeline itself                                             |
| `src/runners/articleManager.svelte.ts` | The sequential queue (one article at a time)                    |
| `src/stores/articleStore.svelte.ts`    | The state of the article that is open                           |
| `src/lib/utils/windowAnalysis.ts`      | The window split, the LLM calls and the context-overflow ladder |
| `src/lib/utils/rawContent.ts`          | Reading and writing the raw body                                |

### Split of responsibilities

- **`viewState`** holds preferences and flags (window level, embedding
  fields, toggles).
- **`articleStore`** holds the data and the progress of the open article.
- The body of an article is **never** in a store: it lives in
  `raw_content/<sha256(url)>.txt` and is read on demand.

---

## The pipeline

### 1. SOURCE

Fetches what the source gives for free. The step returns in two parts:

- **body** — everything the analysis needs, awaited before the step returns:
  - **web**: `extractArticle` (`extract_web_article` Tauri command: headless
    Chromium render + Readability in Rust) → markdown → `compactMarkdown`.
    The body always comes with the extraction.
  - **youtube**: in `full` mode, the transcript
    (`get_youtube_transcript_timed`). It is a separate and expensive request,
    so `metadata` mode skips it.
  - **raw**: the text is already in memory.
- **card decoration** — thumbnail, favicon and channel: started together with
  the body but **not** awaited, so a slow thumbnail, favicon or channel scrape
  never delays the analysis. It is painted as soon as it lands and written to
  the row by a second upsert at the end of the run (see step 3).

The **profile** of a YouTube video is resolved as decoration: the
`web_profiles` row is read first (zero network) and the embedded Chromium
scraper (`scrape_youtube_profile` / `get_youtube_video_info` in
`src-tauri/src/youtube_scrape.rs`) is only asked when the row is missing.

Every step asks _"do I already have this?"_ before spending it:

| Asset     | Already there?             | Action                   |
| --------- | -------------------------- | ------------------------ |
| Raw body  | `raw_content/<sha256>.txt` | Reuse it, no re-fetch    |
| Thumbnail | `web_articles.thumbnail`   | Reuse it, no re-download |
| Analysis  | `article_windows` has rows | Reuse it, no re-analysis |

### 2. RAW

`write_raw_content(url, text)` stores the body. Only sources that gave it
for free write it.

### 3. ARTICLE

`upsert_web_store_article` stores the metadata: title, thumbnail, domain,
profile, date and the `mode`.

The thumbnail and the channel are not there yet (they are decoration), so the
run upserts the row a second time in its `finally` — with whatever the
decoration produced — whether the run succeeded or failed. One writer, in
order: the analysis is never waiting on this.

`mode` is explicit:

| Mode       | Meaning                                            |
| ---------- | -------------------------------------------------- |
| `full`     | Captured **and** analysed                          |
| `metadata` | Captured, pending analysis (completed when opened) |

It replaces the old `template_id` column: the "imported articles" filter is
`mode = 'metadata'`, which is an explicit column instead of a deduction
("no windows yet" would conflate "not analysed" with "the analysis failed").

### 4. ANALYSIS

The only analytic of the app.

- The body is split into windows.
- One LLM call per window, plus one short call that labels its summary
  (best-effort: a failed label only loses the title shown on the card).
- One LLM call merges the window summaries.
- One JSON-schema call extracts article-level typed entities (`PER`, `ORG`,
  `LOC`, `MISC`) from the joined window summaries. A failed extraction is
  reported and leaves the entity list empty without failing the analysis.

The split depends on the source:

- **web**: by markdown headings, one window per section. No knob, no clamp.
- **raw / youtube**: by level. `viewState.windowLevel` is the index into
  `WINDOW_DIVISOR_LADDER = [1, 2, 4, 8, 16]`.

When the context of the model overflows, the run climbs the ladder
(`1 → 2 → 4 → 8 → 16`) and the level it **actually** executed is stored in
`web_articles.analysis_divisor`. The level is never deduced from
`windows.length`.

The result is persisted with `save_article_analysis`, which replaces the
windows of the article in one transaction, stores the article-level entities
(and indexes their names in `article_keywords` for search), and stores the
combined summary.

### 5. TITLE

A stored title is final: it means the article was already processed, so no
scrape or LLM call replaces it. A fresh scrape (watch page title, fallback to
the caller/channel scrape; Readability for web) also wins. Only a titleless
article gets one LLM call seeded with the summary. The result is stored in
`web_articles.title`.

### 6. CATEGORY

The step resolves the categories of the article in this order:

1. The category currently selected in the filters panel (`articleFilters`), if
   any.
2. The categories linked to its profile (channel or domain), awaited first.
3. The embedding classifier (`title + summary` vs the category exemplars).

All three lists are merged, deduplicated in the order above, and persisted in
one `assign_categories_to_article` call. The profile ids are always applied; if
the classifier fails afterwards they are already stored and the run rethrows the
error. The filter selection is a tagging target while it is active: deselecting
it never untags articles already assigned, and it applies to background runs
too (there is no per-view run signal).

The profile categories are a copy made at classification time: changing the
categories of the profile later does not update the articles already classified.

A run that fails before this step (for example a video without captions) still
gets the profile categories: the runner applies them before rethrowing, and the
open path applies them again for rows that already carry an error marker. The
selected filter category is applied on the failure path as well, on top of the
profile fallback (never on the open path).

The step only runs when the article **has no** categories. The refresh icon in
the `CategoryEditor` forces a recalculation with the same order.

### 7. EMBEDDINGS

Only when `viewState.embeddingsEnabled`. Every field of the analysis payload
is embedded in **one call** and indexed into the LanceDB table that carries
the same name (`summary` by default), so the vectors that already exist stay
addressable.

---

## The manager (the queue)

```ts
class ArticleManager {
	queue = $state<string[]>([]);
	active = $state<{ url: string; step: string; done: number; total: number } | null>(null);

	open(url: string, options?: { mode?: 'full' | 'metadata' }): Promise<void>;
	refresh(url: string): void;
	enqueue(url: string, options?: { mode?: 'full' | 'metadata' }): void;
	rerunAnalysis(url: string, options?: { windowLevel?: number }): Promise<void>;
	forget(urls: string | string[]): void;
}
```

- **Concurrency 1**: the `llama-server` is local and single threaded, so
  running two analyses in parallel would only destroy its context cache.
- `processing` (getter): true while anything is queued or running. This is
  the single start → end signal consumed by the topbar status line.
- `open()` paints the cached data immediately and only enqueues the missing
  analysis.
- `refresh()` jumps the queue and redoes everything (body, thumbnail,
  analysis). It only scrapes the video title when no title is stored.
- `rerunAnalysis()` redoes only the windows: the category is never overwritten
  and a stored title is kept (a titleless article gets one from the new
  summary).
- `forget()` drops the article from the queue and aborts its in-flight run.
  It is called by **both** delete paths (article page and dashboard selection)
  before the rows go away, because a run always ends by writing its own row:
  without the abort, deleting an article that is queued or being analysed only
  hides it until the run recreates it and the drain repaints the lists.

### Cancellation

`src/runners/shared/runCancellation.ts` holds the set of cancelled urls (it
lives in its own module so the runner can consult it without importing the
manager that imports the runner).

- `forget()` marks the url and removes its queue entry.
- `runArticle` / `rerunArticleAnalysis` call `throwIfRunCancelled(url)` before
  **every** persistence point (raw body, article row, analysis, title,
  category, embeddings, and the decorated card written in the `finally`), so a
  deleted article is never stored again.
- The abort surfaces as a `RunCancelledError`; the manager swallows it (no log,
  no `error` status, no per-entry card repaint) and moves on to the next entry.
- Enqueuing (or opening) the same url again resumes it: the mark only lives as
  long as the run it cancels.

A run that finishes after the user navigated away **persists** in the
database, but it only writes to the store while its url is still the one on
screen. A **cancelled** run is the exception: it persists nothing at all.

### The view lifecycle around a run

The manager owns the `viewState.loaded` / `viewState.loading` signals:

- When a queued run **starts** for the article on screen: `loading = true`,
  `loaded = false` (the topbar sweep re-arms).
- When a run **ends**: `loading = false` always (a finished queue must never
  leave the view stuck behind the paste guard in `clipboard.ts`), and
  `loaded = true` only when a `full`-mode run belongs to the article on
  screen (the sweep fires once per completed process; metadata captures and
  plain opens never sweep).
- `open()` on an already-analysed article clears `loading` right away and
  does **not** raise `loaded`: the sweep is reserved for process ends.

Pipeline step/status writes (`setStep`, `setStatus`) in the runner and the
manager are guarded by `isCurrent(url)`: a background run never mutates the
state of a different open article.

---

## Opening an article

```ts
await articleManager.open(url);
```

- The cached article and its analysis are read with **two local DB reads**,
  **zero network** and **zero LLM**.
- An already-analysed article with no categories is categorised on open with
  the same order as the pipeline (profile first, then the classifier). The
  category step only runs on a full run, so this is what covers articles
  captured before the profile was categorised.
- An article without an analysis is enqueued and completed on the spot.

---

## Capturing without analysing

`viewState.captureOnlyOnPaste` (dashboard toolbar) turns a paste into a
background capture: the url is enqueued with `mode: 'metadata'` and the user
stays on the dashboard. The article appears in the list when the capture
finishes, and it is analysed when it is opened.

Settings → Analysis → **Exclude auto analysis** holds a comma-separated list of
category ids (the id is shown next to the name on each category page). When the
article's profile — channel or domain — carries one of those categories, the
runner stops after step 3 and stores the row as `mode: 'metadata'`: no windows,
title, classifier or embeddings are generated. The raw body is still written,
so the analysis panel's rerun (and the window-level control) remains the
explicit opt-in. The list starts empty; a built-in `music` category can seed it
later. A failed category read falls back to analysing, so the exclusion never
silently loses an analysis.

### Music is never analysed

The music category (resolved by name, case-insensitive) is a hardwired
exclusion that runs **before the source step**, so the YouTube transcript is
never requested either. It applies when any of these carries the category: the
ids the capture was enqueued with (a paste made from the **music tab**), the
article itself, or its channel. The music tab therefore only assigns the
category: `articleManager.enqueue` adds the music id to `forcedCategoryIds` and
pins the entry to `mode: 'metadata'`, and that capture also tags the channel so
every later video of it inherits the rule. The card title, date and views come
from the watch-page scrape (`get_youtube_video_info`), because no analysis means
no LLM title. An explicit refresh (`force`) still wins and runs the full
pipeline — that is the per-article opt-in.
