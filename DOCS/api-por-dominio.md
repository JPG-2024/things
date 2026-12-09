El research terminó. Aquí está la síntesis agrupada por dominio:

# APIs del repo por dominio

**Alcance**: 97 comandos Tauri registrados (`src-tauri/src/lib.rs:228-326`), 1 endpoint SvelteKit (`/api/chunk`), 2 servidores propios, 6 servicios HTTP externos.

### 1. Inferencia / LLM
| Superficie | Definición | Consumidor |
|---|---|---|
| `llama-server` (2 procesos: `127.0.0.1:8080` inferencia, `0.0.0.0:8083` embeddings) | `src-tauri/src/llama_server.rs:212-266` | `src/lib/utils/llamaHealth.ts:245-310` |
| `POST /v1/chat/completions` (local) | `src/lib/utils/inference/llama-completions.ts:398-403` | `chat-completions-provider.ts:199` |
| `POST /v1/embeddings` (local) | `llama-completions.ts:579-584` | `embeddingStore.ts:174`, `embeddingAnalysis.ts:93`, `categoryEmbeddings.ts:108` |
| Facade de proveedor (opencode / openrouter / llama) | `chat-completions-provider.ts:155-199` | chatStore, taskFactories, windowSummary, reasoningTitle… |
| OpenRouter `https://openrouter.ai/api/v1` | `chat-completions-provider.ts:113-152` | vía facade |
| OpenCode `https://opencode.ai/inference/openai/v1` | `opencode-completions.ts:20,30-70` | vía facade |
| Prompts (barrel obligatorio) | `inference/prompts/index.ts:1-4` | taskFactories, windowSummary, reasoningTitle |

### 2. TTS / Voz
| Superficie | Definición | Consumidor |
|---|---|---|
| `tts_*` (phonon, feature-gated: available/validate/list/synthesize/unload) | `src-tauri/src/phonon_tts.rs:219-323` | `phononService.ts:26-106` |
| Omnivoice HTTP (`VITE_TTS_API_URL`: `/voices`, `/tts/mp3`, DELETE/PATCH) | `ttsService.ts:61-398` | `ttsStore.svelte.ts:696,833` |
| Libra (comparte puerto, `/voices|/styles|/languages`) | `libraService.ts:63-81` | `ttsService.ts:383-395` (`synthLibra`) |
| Whisper STT (`/transcribe-chunks`, `/voices/upload`, `/speech`) | `ttsService.ts:225-266`, `micService.ts:88` | addVoice, mic |
| Orquestador `ttsState` (`engine: omnivoice｜phonon｜libra`) | `ttsStore.svelte.ts:470-833` | TTSPlayer, ConversationMode |

### 3. Scraping / Captura
| Superficie | Definición | Consumidor |
|---|---|---|
| `extract_web_article` (fetch estático + readabilityrs + SSRF guard) | `src-tauri/src/article_scrape.rs:448-463` | `articleExtractor.ts:22` |
| `get_youtube_transcript_timed` (emite `flow-status`) | `src-tauri/src/youtube.rs:174-198` | `articleSources.ts:215` |
| `scrape_youtube_profile` / `get_youtube_video_owner` / `youtube_browser_status` | `youtube_scrape.rs:457-494` | `scrapStore:126,143`, `externalServicesHealth.ts:63` |
| Chromium único compartido (lazy, `spawn_blocking`) | `browser.rs:16-18,70-100` | ambos scrapers |
| Perfil remoto Scrapy (`fetch_remote_profile`) | `web_store.rs:2512-2553` | **wrapper muerto** |

### 4. Artículos / Runner
| Superficie | Definición | Consumidor |
|---|---|---|
| `runArticle` — pipeline `source → raw → article → analysis → title → category → embeddings` | `articleRunner.ts:242` | `articleManager:452` |
| Cola secuencial (`open/refresh/enqueue/rerun/forget`) | `articleManager.svelte.ts:584` | urlRouter, clipboard, scrapStore, UI |
| `articleSources` (3 extractores) | `articleSources.ts:105,174,369` | solo `articleRunner` |
| `taskFactories` (título, categorías) | `taskFactories.ts:31-229` | `articleRunner:40-46` |
| `rawContent` (cuerpo nunca en store) | `rawContent.ts:15-65` | runner, agente, ChatStore, UI |
| `agent` (loop + tools `search/read_raw_content`) | `agent/*` → `chatStore:28,526` | chat |
| **`webStore` — fachada de 46 comandos** | `src/stores/webStore.ts` | toda la app |

### 5. Embeddings / Búsqueda
LanceDB: `index_chunks`, `search_similar_chunks`, deletes, exemplars → `embedding_store.rs:165-903` → `embeddingStore.ts:52-125`. El frontend calcula vectores; Rust solo almacena/busca. Búsqueda literal con `grep::regex` en `web_store.rs:3209`.

### 6. DB / Workspaces
`db_list|create|switch|rename|delete|export|import` → `db_manager.rs:390-552` → `dbManager.ts` → `dbState.svelte.ts:121`. Punto único de paths (`database_path:136`, `media_dir:152`…).

### 7. Media / Descargas / Audio
`download_and_save_image` (`download_media.rs:26`), `download_track` con Channel (`track_download.rs:56`), `start/stop_system_audio_recording` (solo Linux), servidor axum `GET /embed?v=` (`embed_server.rs:141-151`).

### 8. Logging / Errores / Loading
`set_log_level`/`set_module_log` → `appLog.ts:64` (única puerta a plugin-log). `errorStore.report:132`, `loadingStore:152`. Eventos: `flow-status`, `active-changed`.

### 9. Estado UI
`viewState:485`, `settingsPersistence:40`, `promptState:74`, `scrapStore:402`, `musicState:201`, `globalShortcutStore:109`.

---

## Hallazgos

**(a) Duplicadas/solapadas**
- `download_media copy.rs` — entero comentado, no compila, no declarado.
- `chromadb.rs` — vector store legacy (asume `localhost:8000`, crates inexistentes); el vivo es LanceDB.
- `LEGACY/` duplica `llama-completions.ts` e invoca comandos inexistentes.
- `ttsService` vs `libraService` — auth, errores y `POST /tts/mp3` duplicados.
- `files.ts` vs `media.ts` — dos wrappers del mismo `download_and_save_image`.
- `llamaHealth` vs `externalServicesHealth` — misma heurística `/health`, dos pollers de 15 s.
- Dos capas de "thinking" en `chat-completions-provider.ts:55-109` y `openai-compatible.ts:70-109`.
- `dbManager.ts` / `dbState` / `db_manager.rs` — tres capas homónimas.

**(b) APIs muertas**
- `get_youtube_transcript_timed_text`, `read_raw_content` (por key), `delete_category_exemplars_for_article`, `fetch_remote_profile` (+ su wrapper TS), `chromadb::*`, `llm_client.rs` (vacío), `audio_capture_macos.rs` (no declarado), `routes/api/chunk/+server.ts` (se fetch-ea a sí mismo), **`viewState.aiUrl`** (se persiste pero nadie lo lee), evento `active-changed` sin listener.

**(c) Inconsistencias**
1. `domain` vs `profile`: conviven ambos vocabularios; `deleteProfileById` llama `delete_web_store_domain`.
2. Dos bases de OpenCode: chat en `/inference/openai/v1`, modelos en `/inference/v1/models`.
3. El embeddings llama escucha en `0.0.0.0` (expuesto en todas las interfaces) — **posible issue de seguridad**.
4. `VITE_TTS_API_URL` y `VITE_WHISPER_API_URL` sin fallback (otros sí).
5. Invokes directos fuera de los wrappers (`+page.svelte:163`, `settingsStore:613`).
6. `webStore.ts` no es un store rune, es fachada IPC.
7. Tipos Rust↔TS duplicados sin codegen (`LlamaServerStatus`).
8. `fetch_remote_profile` acepta `base_url` desde la webview **sin el guard SSRF** que sí tiene `article_scrape.rs:131-230`.
9. SQL por interpolación en `get_web_store_article_by_url` (`web_store.rs:1961`).

---

¿Cómo quieres continuar? Puedo: (1) profundizar en algún dominio concreto, (2) convertir esto en un doc en `DOCS/`, (3) planificar un trabajo de limpieza (borrar muertas, consolidar duplicados), o (4) investigar a fondo los dos puntos de seguridad (`0.0.0.0`, SSRF de `fetch_remote_profile`).
