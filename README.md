# Things

Things is a local-first desktop app for collecting, analyzing and exploring a
personal library of web articles and YouTube videos.

It captures content with a shared headless Chromium browser, stores the extracted
text locally, and runs a sequential analysis pipeline (summary, entities, title,
categories and embeddings) against local `llama.cpp` servers. The library can be
searched, filtered and explored through chat agents, and articles can be read with
synthesized audio via on-device TTS profiles.

All data lives under the app's local workspace directory (`things.db`,
`raw_content/`, `media/`, `embeddings/`). No cloud account or hosted AI service is
required; inference, embeddings and scraping run on your machine.

## Features

- Capture web articles and YouTube videos, or paste raw text
- Extract and analyze content with local chat/embedding models
- Organize articles with profiles, categories and extracted entities
- Search raw content and chat with agents over the library
- Generate speech with local voice profiles
- Workspace backup/restore as ZIP archives

## Tech Stack

- **Frontend:** SvelteKit + Svelte 5 runes, TypeScript, Vite
- **Desktop shell/backend:** Tauri v2, Rust
- **Storage:** SQLite (`rusqlite`) with sqlite-vec semantic embeddings, local files
- **Scraping:** in-process Chromium via `rustwright`
- **AI:** OpenAI-compatible local `llama.cpp` inference and embeddings servers
- **TTS:** local Phonon voice profiles

## Requirements

- [Bun](https://bun.sh/)
- [Rust](https://www.rust-lang.org/tools/install) (stable toolchain)
- [Tauri v2 system dependencies](https://v2.tauri.app/start/prerequisites/)
  for your OS
- Chromium available to the system (path configurable in Settings → Scraping)
- For AI features: a `llama.cpp` install with one chat model and one embedding
  model. See [DOCS/llama-server.md](DOCS/llama-server.md) for the expected ports
  and startup flags.

## Run in Development

```bash
bun install
bun run tauri dev
```

On Linux, use one of the repo scripts when needed:

```bash
bun run linux      # sets WEBKIT_DISABLE_DMABUF_RENDERER=1
bun run linux-x11  # forces X11 and VITE_DIRECT_EMBED=1
```

`llama.cpp` servers are started manually and are not spawned by the app. By
default Things expects inference on `127.0.0.1:8080` and embeddings on
`127.0.0.1:8083`; both ports are configurable in Settings → Llama.cpp.

## Build

Build the frontend (static assets only):

```bash
bun run build
```

Build the full desktop bundle:

```bash
bun run tauri build
```

Build a Linux AppImage with the repo's environment flags:

```bash
bun run build-linux
```

## Checks and Tests

```bash
bun run test
bun run lint
bunx svelte-check --tsconfig ./tsconfig.json
```

Rust tests:

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

## Documentation

- [DOCS/ArticleRunner.md](DOCS/ArticleRunner.md) — article capture/analysis pipeline
- [DOCS/chat-agents.md](DOCS/chat-agents.md) — configurable chat agents
- [DOCS/llama-server.md](DOCS/llama-server.md) — local model servers
- [DOCS/tts-flow.md](DOCS/tts-flow.md) — voice/TTS flow
- [AGENTS.md](AGENTS.md) — repository conventions and architecture notes
