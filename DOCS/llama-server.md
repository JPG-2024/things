# Local llama-server (llama.cpp)

Things connects to **manually started** [`llama.cpp`](https://github.com/ggml-org/llama.cpp)
servers for its local AI features. The app does not spawn, stop, or manage
server processes.

Two OpenAI-compatible servers are expected:

- **inference** — chat/completions server (default port `8080`).
- **embeddings** — embeddings server (default port `8083`).

The app only polls the configured ports for health and discovers the served
model ids from each server's `GET /v1/models`. Both appear in **Settings →
Llama.cpp → Services**.

## Requirements

- A `llama.cpp` executable with the `serve` command (unified `llama` CLI v0.4+,
  or a standalone `llama-server`).
- One chat/instruct `.gguf` model and one embedding `.gguf` model.
- Enough VRAM or system RAM for the model, context window and KV cache.

## Start the servers manually

Example inference server:

```bash
llama serve \
  -m /path/to/chat-model.gguf \
  --host 127.0.0.1 --port 8080 \
  --n-gpu-layers 99 \
  -c 32768 -b 512 \
  --cache-type-k q8_0 --cache-type-v q8_0
```

Example embeddings server:

```bash
llama serve \
  -m /path/to/embedding-model.gguf \
  --embedding --pooling mean \
  --host 127.0.0.1 --port 8083 \
  --n-gpu-layers 99 \
  --ctx-size 8192
```

Adjust context size, prompt-cache budget (`--cache-ram`), GPU offload and
sampling flags to match your hardware and model. Add `--jinja` to the inference
server when tool calling is needed.

## Configure ports in the app

Open **Settings → Llama.cpp**:

| Field           | What it sets                                   |
| --------------- | ---------------------------------------------- |
| Inference port  | Port of the manually started chat server       |
| Embeddings port | Port of the manually started embeddings server |

The Services rows show each server's status, configured port and the model ids
returned by `/v1/models` (for example `online · :8080 · my-model.gguf`). When a
server exposes multiple models, the row shows the first one plus `+N`; hover to
see the full list.

Defaults on first run come from `VITE_LLAMA_URL` and `VITE_EMBEDDINGS_URL`
(`http://127.0.0.1:8080` and `http://127.0.0.1:8083`). The ports are persisted
in `settings.json`.

## Health and model discovery

`src/lib/utils/llamaHealth.ts` polls both base URLs adaptively (15 s while
healthy, backing off to 60 s while down). For each server it:

1. Requests `GET /v1/models`; a successful response marks the service online
   and provides the discovered model ids.
2. Falls back to `GET /health` if `/v1/models` is unavailable or returns an
   error.

The results live in `viewState` (`inferenceServiceUp`, `embeddingsServiceUp`,
`inferenceModels`, `embeddingsModels`) and power the health dots and Settings
Services rows.

## Endpoints used

| Server     | Endpoint                    | Consumer                                       |
| ---------- | --------------------------- | ---------------------------------------------- |
| inference  | `POST /v1/chat/completions` | `src/lib/utils/inference/llama-completions.ts` |
| embeddings | `POST /v1/embeddings`       | `src/lib/utils/inference/llama-completions.ts` |
| both       | `GET /v1/models`, `/health` | `src/lib/utils/llamaHealth.ts`                 |

## Troubleshooting

- **Service shows offline**: confirm the server is running and listening on the
  configured port, and that the port field matches.
- **Service is online but no model is shown**: the server's `/v1/models`
  response did not contain a recognizable `id`/`model`/`name`; check the server
  logs or try `curl http://127.0.0.1:<port>/v1/models`.
- **Tool calls are rejected**: start the inference server with `--jinja` and a
  tool-aware chat template.
- **Embeddings fail**: verify the embeddings server was started with
  `--embedding` and is reachable on the embeddings port.
