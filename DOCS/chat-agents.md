# Chat Agents

Documento técnico del modelo de **agentes configurables** para el chat: cada
agente es un *bundle* de configuración (system prompt, tools, sampling y knobs
del loop) y el **agente activo** alimenta todos los modos de conversación:
chat plano, la ruta de `answerWindows`, el agent loop y el modo voz.

> Estado: implementado. Implementación en `src/runners/agent/definitions.ts`,
> `src/stores/viewStore.svelte.ts`, `src/components/AgentEditor.svelte` y
> `src/components/inputs/AgentDropdown.svelte`.

---

## 1. Concepto

Un agente no es un proceso ni una sesión: es un registro de configuración con
un `id` estable. El runtime siempre resuelve **un** agente activo y lee de él:

- el system prompt que se manda al provider,
- el subconjunto de tools que el loop expone al modelo,
- los knobs del loop (`maxIterations`, `minToolCalls`, `toolChoice`, efforts,
  caps de búsqueda/lectura),
- los parámetros de sampling (`temperature`, `maxTokens`, `topP`, penalties).

```text
agente activo = chatAgents.find(id === chatActiveAgentId)
```

**El agente define el modo.** No hay interruptor de agent loop: un agente con
tools corre `runAgentLoop` y uno sin tools responde en un solo pase. "Chat" es
un agente sin tools; "Research" es el agente con las seis tools.

El agente activo es una preferencia global (no por slot de chat): el selector
vive en el `ChatInputBar` y el editor en Conversation settings. No hay agentes
por conversación en esta versión.

Decisiones de diseño:

| Decisión                                                 | Motivo                                                                 |
| -------------------------------------------------------- | ---------------------------------------------------------------------- |
| El modo se deriva de `toolNames`, no de un flag           | Una sola fuente de verdad; borrar tools es apagar el loop.             |
| `activeChatAgent` derivado con fallback runtime           | Ningún modo se queda sin prompt/sampling aunque se borren agentes.     |
| El fallback siempre es un agente **sin tools**            | Una lista vacía o un id huérfano nunca encienden tools por accidente.  |
| Definiciones puras en `src/runners/agent/`                | Testeables sin Tauri y sin ciclos de import.                           |
| Una sola lista global de agentes                          | El loop del chat es único; no hay pipeline por agente.                 |
| Todo se persiste en `settings.json` (`view`)              | Un solo archivo y un solo ciclo de hidratación.                        |
| El editor edita, el selector de la barra activa           | Retocar un agente no cambia el modo de la conversación en curso.       |

---

## 2. Estructura básica de entrada

### Entry points

| Entrada                              | Quién la usa                    | Qué hace                                                        |
| ------------------------------------ | ------------------------------- | --------------------------------------------------------------- |
| `AgentDropdown` (barra del chat)     | Usuario                         | Setea `chatActiveAgentId` (`setActiveChatAgent`).               |
| Hotkey `Alt+A` (barra del chat)      | Usuario                         | Cicla `chatAgents` en orden de lista.                           |
| `AgentEditor` (Conversation settings)| Usuario                         | Crea/edita/borra agentes; edita prompt, tools, loop y sampling. |
| `chatStore.send()`                   | Chat plano y composer           | Resuelve el agente activo y arma el request.                    |
| `ConversationMode.generateResponse()`| Modo voz                        | Usa prompt/sampling del agente activo.                          |
| `answerWindows()`                    | Ruta de body largo              | Usa sampling del agente activo.                                 |
| `loadSettings()`                     | Arranque                        | Hidrata y normaliza agentes + id activo.                        |

### Shape de un agente

```jsonc
{
	"id": "research",
	"name": "Research",
	"systemPrompt": "Eres un asistente que responde preguntas sobre la biblioteca…",
	"toolNames": [
		"search_raw_content",
		"read_raw_content",
		"extract_web_links",
		"read_web_page",
		"list_current_articles",
		"download_tracks"
	],
	"toolChoice": "auto",
	"maxIterations": 8,
	"minToolCalls": 0,
	"iterationEffort": "none",
	"briefEffort": "none",
	"briefBodyCapChars": 3000,
	"searchKnobs": {
		"contextChars": 60,
		"snippetCapChars": 300,
		"resultCap": 15,
		"readBodyCapChars": 12000,
		"linksResultCap": 30,
		"currentListCap": 30
	},
	"sampling": {
		"temperature": 1,
		"maxTokens": 5000,
		"topP": 1,
		"frequencyPenalty": 0,
		"presencePenalty": 0
	}
}
```

### Persistencia (`settings.json`)

La sección `view` pasa a incluir:

```jsonc
{
	"view": {
		"chatAgents": [
			/* ChatAgentDefinition[] */
		],
		"chatActiveAgentId": "chat"
		// …resto de preferencias sin cambios
	}
}
```

Los keys globales viejos (`chatAgentEnabled`, `conversationSystemPrompt`,
`conversationTemperature`, `chatToolChoice`, `chatAgentMaxIterations`, etc.)
**se ignoran** al cargar. DEV MODE: no se escribe migración; al siguiente
guardado desaparecen.

---

## 3. Mapa de módulos

```mermaid
flowchart TB
    subgraph Entry["Entradas"]
        E1["ChatInputBar"]
        E2["ConversationSettingsModal"]
        E3["Drawer conversation-settings"]
        E5["ConversationMode"]
    end

    subgraph UI["Componentes"]
        U1["AgentDropdown"]
        U2["AgentEditor"]
        U3["SettingsModal · Chat context (solo embeddings)"]
    end

    subgraph State["Estado y persistencia"]
        S1["viewStore · chatAgents / chatActiveAgentId / activeChatAgent"]
        S2["settingsStore · settings.json"]
    end

    subgraph Domain["Dominio del agente"]
        D1["definitions.ts · tipos + defaults + normalize"]
        D2["tools.ts · AGENT_TOOLS / createAgentTools"]
        D3["loop.ts · runAgentLoop"]
    end

    subgraph Runtime["Ejecución"]
        R1["chatStore · send"]
        R2["questionWindows · answerWindows"]
        R3["ConversationMode · generateResponse"]
    end

    E1 --> U1
    E2 --> U2
    E3 --> U2
    U3 -.->|"solo embeddings"| S2
    E5 --> R3
    U1 --> S1
    U2 --> S1
    S1 --> S2
    D1 --> S1
    R1 --> S1
    R1 --> D3
    D3 --> D2
    D2 --> D1
    R2 --> S1
    R3 --> S1
```

### Responsabilidades

| Módulo                                       | Rol                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------- |
| `src/runners/agent/definitions.ts`           | Tipos, defaults, `createChatAgent`, `resolveAgentTools`, `normalize`.|
| `src/runners/agent/tools.ts`                 | Implementación y schemas de las tools (`AGENT_TOOLS`).               |
| `src/runners/agent/loop.ts`                  | Orquestación del loop; sampling de `defaultComplete`.                |
| `src/stores/viewStore.svelte.ts`             | Estado reactivo: lista + id activo + derivado + CRUD.                |
| `src/stores/settingsStore.svelte.ts`         | Serialización/hidratación de agentes.                               |
| `src/stores/chatStore.svelte.ts`             | Arma el request y elige rama (windows / agent loop / plano).        |
| `src/components/AgentEditor.svelte`          | CRUD y edición de todos los campos de un agente.                    |
| `src/components/inputs/AgentDropdown.svelte` | Selector con búsqueda en la barra del chat.                          |
| `src/lib/utils/questionWindows.ts`           | Sampling de `answerWindows`.                                        |
| `src/components/ConversationMode.svelte`     | System prompt y sampling del modo voz.                              |

---

## 4. Modelo de datos

```mermaid
classDiagram
    class ChatAgentDefinition {
        +string id
        +string name
        +string systemPrompt
        +string[] toolNames
        +string toolChoice
        +number maxIterations
        +number minToolCalls
        +string iterationEffort
        +string briefEffort
        +number briefBodyCapChars
    }

    class AgentSampling {
        +number temperature
        +number maxTokens
        +number topP
        +number frequencyPenalty
        +number presencePenalty
    }

    class AgentSearchKnobs {
        +number contextChars
        +number snippetCapChars
        +number resultCap
        +number readBodyCapChars
        +number linksResultCap
        +number currentListCap
    }

    class AgentTool {
        +LlamaTool schema
        +string summary
        +execute(args, context)
    }

    ChatAgentDefinition *-- AgentSampling
    ChatAgentDefinition *-- AgentSearchKnobs
    ChatAgentDefinition --> AgentTool : toolNames
```

`ChatReasoningEffort` se importa **type-only** desde `viewStore`;
`definitions.ts` no importa runtime de ningún store, así que no hay ciclo
(`viewStore` sí importa `definitions` en runtime).

### Defaults y helpers

```ts
export const AGENT_SAMPLING_DEFAULTS: AgentSampling;
export const DEFAULT_AGENT_SYSTEM_PROMPT: string; // conversación plana
export const PLAIN_CHAT_AGENT: ChatAgentDefinition; // id 'chat', sin tools
export const RESEARCH_CHAT_AGENT: ChatAgentDefinition; // id 'research', 4 tools
export const DEFAULT_CHAT_AGENTS = [PLAIN_CHAT_AGENT, RESEARCH_CHAT_AGENT];
export const FALLBACK_CHAT_AGENT = PLAIN_CHAT_AGENT;

export function cloneAgent(agent: ChatAgentDefinition): ChatAgentDefinition;
export function resolveAgentTools(agent: ChatAgentDefinition): Record<string, AgentTool>;
export function hasAgentTools(agent: ChatAgentDefinition): boolean;
export function resolveAgentSystemPrompt(agent: ChatAgentDefinition): string;
export function createChatAgent(name: string, existingIds?: Iterable<string>): ChatAgentDefinition;
export function normalizeChatAgents(raw: unknown): ChatAgentDefinition[];
export function resolveActiveAgentId(agents: ChatAgentDefinition[], requested: unknown): string;
```

Catálogo de seeds:

| Agente     | id         | tools | prompt                                    |
| ---------- | ---------- | ----- | ----------------------------------------- |
| `Chat`     | `chat`     | —     | `DEFAULT_AGENT_SYSTEM_PROMPT` (conciso)    |
| `Research` | `research` | 4     | `AGENT_DEFAULT_SYSTEM_PROMPT` (biblioteca) |

`createChatAgent` nace **sin tools**: convertir un agente en research es una
edición explícita del panel Tools, nunca un efecto de crearlo.

### Normalización al cargar

`normalizeChatAgents` aplica, por entrada:

| Campo                | Regla                                                                 |
| -------------------- | --------------------------------------------------------------------- |
| `id`                 | string no vacío; si falta, se descarta la entrada.                    |
| `name`               | string; vacío cae al `id`.                                            |
| `systemPrompt`       | string; vacío es válido (se resuelve al default en runtime).          |
| `toolNames`          | dedupe; se descartan las que no existen en `AGENT_TOOLS`.             |
| `toolChoice`         | `auto`/`required`; si no hay tools, se fuerza `auto`.                 |
| `maxIterations`      | entero clamp `[1, 20]`.                                               |
| `minToolCalls`       | entero clamp `[0, 10]`; si no hay tools, `0`.                         |
| efforts              | `none`/`low`/`medium`/`high`; inválido → `none`.                      |
| `briefBodyCapChars`  | entero clamp `[300, 50000]`.                                          |
| `searchKnobs`        | cada cap clampeado a los rangos del editor.                           |
| `sampling`           | temp `[0,2]`, maxTokens `[100,16000]`, topP `[0,1]`, penalties `[-2,2]`. |

Si la lista queda vacía, se siembran **ambos** defaults. `resolveActiveAgentId`
conserva el id pedido si existe; si no, activa el primer agente sin tools y solo
después el primero de la lista.

`resolveAgentSystemPrompt` cae al default **del tipo de agente**: prompt de
biblioteca si tiene tools, prompt conversacional si no.

---

## 5. Flujos

### 5.1 Selección de agente

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuario
    participant AD as AgentDropdown
    participant VS as viewStore
    participant SS as settingsStore
    U->>AD: elige agente
    AD->>VS: setActiveChatAgent(id)
    VS-->>VS: activeChatAgent = find(id) ?? first ?? DEFAULT
    VS-->>SS: $effect → serializeView()
    SS->>SS: settings.json · view.chatAgents + chatActiveAgentId
```

Elegir un agente con tools enciende el loop **porque el agente las declara**; no
hay toggle que sincronizar. `Alt+A` cicla la lista desde cualquier punto de la
barra.

### 5.2 Un turno de chat

La rama de windows tiene precedencia histórica: si el slot está leyendo un body
largo, ese modo gana. El agente solo aporta sampling en ese caso.

```mermaid
flowchart TD
    S["chatStore.send()"] --> R["cloneAgent(activeChatAgent)"]
    R --> SP["systemPrompt = scope.systemPrompt ?? resolveAgentSystemPrompt(agent)"]
    SP --> W{"bodyKey && rawBody?"}
    W -- "sí" --> AW["answerWindows · sampling del agente"]
    W -- "no" --> G{"hasAgentTools(agent)?"}
    G -- "sí" --> AL["runAgentLoop · tools + knobs del agente"]
    G -- "no" --> PL["chatCompletions plano · sampling del agente"]
```

El turno captura el agente **una vez** (copia plana): cambiarlo durante la
respuesta no mezcla dos prompts ni dos sets de tools en la misma cadena.

Nota: `runAgentLoop` se llama con `systemPrompt: ''` porque el prompt del
agente ya viaja como primer mensaje `system` en `historyForApi`. Así no se
duplica.

### 5.3 Agent loop con tools del agente

```mermaid
sequenceDiagram
    autonumber
    participant CS as chatStore
    participant L as runAgentLoop
    participant P as llama-server
    participant T as AgentTool
    CS->>L: tools=resolveAgentTools(agent), searchKnobs, maxIterations, minToolCalls, toolChoice, efforts
    loop hasta maxIterations o respuesta final
        L->>P: completion(messages, tools, tool_choice)
        alt finish_reason = tool_calls
            P-->>L: tool_calls
            L->>T: execute(args, { knobs })
            T-->>L: ToolResult (text + sources)
            L->>P: mensajes assistant(tool_calls) + tool
        else respuesta final
            P-->>L: texto
        end
    end
    L-->>CS: AgentLoopResult
```

Flujo interno del loop (sin cambios de contrato):

```mermaid
flowchart TD
    A["runAgentLoop(options)"] --> B["complete() con Object.values(tools).map(schema)"]
    B --> C{"finish_reason = tool_calls?"}
    C -- "no" --> D{"executedCallKeys >= minToolCalls?"}
    D -- "no" --> N["nudge al modelo y continuar"]
    D -- "sí" --> E["maybeConclude()"]
    C -- "sí" --> F["por cada call: tool.execute(args, {knobs})"]
    F --> G["push role:tool + acumular sources"]
    G --> H["brief si la tool devolvió 1 source y args.url"]
    H --> B
    E --> Z["AgentLoopResult"]
```

### 5.4 Modos sin loop

```mermaid
flowchart LR
    subgraph Voz["ConversationMode"]
        V1["historyForApi[0] = resolveAgentSystemPrompt(agent)"]
        V2["chatCompletions · agent.sampling"]
    end
    subgraph Windows["answerWindows"]
        W1["sampling = activeChatAgent.sampling"]
    end
    subgraph Plano["chatStore plain"]
        P1["historyForApi[0] = prompt del agente"]
        P2["chatCompletions · agent.sampling"]
    end
```

El texto transcrito del modo voz se manda tal cual: el prompt del agente es la
única capa de instrucciones (el viejo `conversationExtraUserPrompt` se eliminó).

---

## 6. Persistencia

```mermaid
flowchart TD
    A["settings.json · view"] --> B["applyView(raw)"]
    B --> C["normalizeChatAgents(raw.chatAgents)"]
    C --> D{"¿lista vacía?"}
    D -- "sí" --> E["seeds: [Chat, Research]"]
    D -- "no" --> F["agentes normalizados"]
    F --> G["resolveActiveAgentId(agents, raw.chatActiveAgentId)"]
    E --> G
    G --> H["conservar id | primer agente sin tools | primero"]
```

Ciclo de escritura (existente): `startSettingsPersistence` monta un
`$effect.root` cuyo `$effect` serializa `serializeView()` en cada cambio de
`viewState`. `chatAgents` se pasa por `$state.snapshot` para guardar un plain
object, igual que `cardLayout`/`chatSearchTables`.

```mermaid
flowchart LR
    A["edición en AgentEditor"] --> B["mutación de viewStore.chatAgents"]
    B --> C["$effect de settingsStore"]
    C --> D["serializeView() · $state.snapshot"]
    D --> E["settings.json"]
```

---

## 7. UI

### 7.1 Árbol de componentes

```mermaid
flowchart TD
    L["+layout.svelte"] --> C["ChatInputBar"]
    L --> DR["Drawer conversation-settings"]
    L --> MS["Modal settings"]
    C --> AD["AgentDropdown"]
    C --> CM["ConversationSettingsModal"]
    CM --> AE["AgentEditor"]
    DR --> AE
    MS --> SM["SettingsModal · Chat context (solo embeddings)"]
```

### 7.2 Barra del chat

Cluster nuevo en `.chat-input-bar__controls`, antes de la rejilla de iconos:

```text
[ chip: nombre del agente activo ]  [ AgentDropdown (icono Bot) ]  …resto de controles
```

- El chip reusa el look de `chat-input-bar__scope`: gris para chat plano,
  primario cuando el agente declara tools.
- `AgentDropdown` clona `LanguageDropdown`: `SearchDropdown`, trigger de icono,
  `options` desde `viewState.chatAgents`, `onSelect` →
  `viewState.setActiveChatAgent(id)`. El subtítulo de cada fila dice
  `N tools` o `plain chat`.
- `Alt+A` cicla la lista (`ignoreInputs: false`, porque Alt+A no escribe).
- El `ToggleIcon FileSearchCorner` (agent loop) se eliminó: el modo es el
  agente.

### 7.3 `AgentEditor`

```mermaid
flowchart LR
    subgraph AE["AgentEditor"]
        P["Picker · SearchDropdown + use/new/delete"]
        I["Identity · name + systemPrompt"]
        T["Tools · checkbox por AGENT_TOOLS + force tool call"]
        K["Loop · iterations, minToolCalls, briefBodyCap, efforts, search knobs"]
        S["Sampling · temperature, maxTokens, topP, penalties"]
    end
    P --> I --> T --> K --> S
```

- **Editar ≠ usar**: el picker elige qué agente se edita; el modo solo cambia
  desde la barra. Cuando el editado no es el activo, la cabecera ofrece
  `use`; cuando lo es, muestra el badge `active`.
- **New**: `createChatAgent(...)` → push + pasar a editarlo (sin tools y sin
  activarlo).
- **Delete**: deshabilitado con un solo agente. Si se borra el activo, se
  activa un agente sin tools.
- **Tools pane**: un `CheckboxField` por key de `AGENT_TOOLS`; label =
  `schema.function.name`, tooltip = `tool.summary` (la `description` larga es
  para el modelo). Es el "pairing" pedido.
- Con cero tools se ocultan `Force a tool call`, `minToolCalls`, efforts y
  knobs, y un hint explica que el agente responde en un pase.
- Montado en `ConversationSettingsModal` (`Spacer "Agents"`, icono `Bot`) y en el
  drawer `ConversationSettings` (modo voz). El drawer conserva su nombre porque
  `+layout.svelte` lo usa como guarda de hotkey.

### 7.4 Limpieza del `SettingsModal`

El `Spacer "Chat context"` conserva únicamente lo de embeddings. Se eliminaron:

- `Agent loop (search article bodies)`,
- `Force a tool call`,
- todos los `NumberField`/`SearchDropdownField` de knobs del agente.

El `Spacer "Chat context"` ya no configura agentes.

---

## 8. Invariantes y casos borde

| Caso                                        | Comportamiento                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `activeChatAgent` nunca es `null`           | `$derived(find ?? chatAgents[0] ?? FALLBACK_CHAT_AGENT)`.                  |
| Borrar el último agente                     | Prohibido: `removeChatAgent` devuelve `false`.                             |
| Recargar con `chatAgents: []`               | `normalizeChatAgents` siembra `Chat` + `Research`.                         |
| `chatActiveAgentId` huérfano                | Se activa el primer agente **sin tools**.                                  |
| `toolNames` con names desconocidos          | Se descartan; no rompen el loop.                                           |
| Agente sin tools                            | La rama es chat plano (no se llama al loop).                               |
| `toolChoice: required` sin tools            | Se normaliza a `auto`.                                                     |
| `minToolCalls > 0` sin tools                | Se normaliza a `0` y nunca entra al loop.                                  |
| `systemPrompt` vacío                        | `resolveAgentSystemPrompt` devuelve el default del tipo de agente.         |
| Scope con `systemPrompt` propio             | Tiene prioridad sobre el prompt del agente (solo en ese slot).             |
| Cambiar de agente a mitad de turno          | El turno en curso conserva la copia que capturó al empezar.                |
| Keys globales viejos en `settings.json`     | Se ignoran al cargar; se pierden al siguiente guardado.                    |

---

## 9. Mapa de cambios por archivo

| Archivo                                                   | Cambio                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------- |
| `src/runners/agent/definitions.ts`                         | **Nuevo.** Tipos, defaults, helpers y normalización.                   |
| `src/runners/agent/definitions.test.ts`                    | **Nuevo.** Tests de helpers.                                           |
| `src/runners/agent/tools.ts`                               | `AgentTool.summary` (texto corto del editor).                          |
| `src/runners/agent/loop.ts`                                | `defaultComplete` lee `activeChatAgent.sampling`.                      |
| `src/stores/viewStore.svelte.ts`                           | Agrega agentes/activo/derivado/CRUD; elimina los globales de conversación.|
| `src/stores/settingsStore.svelte.ts`                       | Serializa/hidrata `chatAgents` + `chatActiveAgentId`; limpia campos viejos.|
| `src/stores/chatStore.svelte.ts`                           | Resuelve agente; prompt, sampling, tools y knobs por agente; rama por tools.|
| `src/lib/utils/questionWindows.ts`                         | Sampling del agente activo.                                            |
| `src/components/ConversationMode.svelte`                   | Prompt/sampling del agente; elimina `extraPrompt`.                     |
| `src/components/AgentEditor.svelte`                        | **Nuevo.** Editor del agente seleccionado.                             |
| `src/components/inputs/AgentDropdown.svelte`               | **Nuevo.** Selector con búsqueda.                                      |
| `src/components/ChatInputBar.svelte`                       | Chip + dropdown + `Alt+A`; elimina el toggle del loop.                 |
| `src/components/modals/ConversationSettingsModal.svelte`    | Reemplaza Style/Completion por `AgentEditor`.                          |
| `src/components/ConversationSettings.svelte`                | Pasa a renderizar `AgentEditor`.                                       |
| `src/components/modals/SettingsModal.svelte`                | Quita knobs de agente; deja embeddings.                                |
| `src/routes/+layout.svelte`                                 | Sin cambios (conserva el drawer y su guarda).                          |

---

## 10. Tests

`src/runners/agent/definitions.test.ts`:

- `resolveAgentTools` devuelve el subconjunto pedido y descarta names
  desconocidos.
- `hasAgentTools` es `false` para el agente sin tools.
- `createChatAgent` siembra defaults, deriva el slug y evita ids repetidos.
- `normalizeChatAgents` clampea rangos, descarta entradas sin `id`, fuerza
  `auto`/`minToolCalls: 0` sin tools y siembra los defaults si la lista queda
  vacía.
- `resolveAgentSystemPrompt` cae al default del tipo de agente con prompt vacío.
- `resolveActiveAgentId` nunca devuelve un id ausente y prefiere el agente sin
  tools.

Validación:

```bash
bun test
bunx svelte-check --tsconfig ./tsconfig.json \
  src/components/AgentEditor.svelte \
  src/components/inputs/AgentDropdown.svelte \
  src/components/ChatInputBar.svelte 2>&1 | head -100
```

Smoke manual: crear/editar/borrar agentes, pairing de tools, prompt y sampling
por agente, chip + selector en la barra (`Alt+A`), y que plano/windows/voz/loop
usen el agente activo; recargar y comprobar persistencia.

---

## 11. Fuera de alcance

- Agentes por slot de conversación (el activo es global).
- Prompts por agente para brief/conclusión (`AGENT_BRIEF_SYSTEM_PROMPT` y
  `AGENT_CONCLUSION_SYSTEM_PROMPT` siguen siendo constantes del módulo; el
  effort de la conclusión sigue el Lightbulb global).
- `keepToolResults` y `conclude` no son knobs del agente: siguen siendo
  parámetros del loop que el chat fija.
- Herramientas nuevas: el editor lista las que existan en `AGENT_TOOLS`; agregar
  una tool sigue siendo el flujo de `tools.ts` (schema + `summary` + `execute` +
  entry en el record).
