# Caché de artículos y listas

`src/stores/articleCacheStore.svelte.ts` es la caché en memoria de las listas de
la app (perfiles, dominios, artículos, música, raw, categorías y artículos por
perfil). Cada lista es un `PaginationResource` (`src/stores/paginationResource.svelte.ts`),
excepto el catálogo de categorías, que es un `SvelteMap` con su propio estado de
paginación.

Invariantes:

- Una lista se identifica por su **firma** (los params serializados). `visibleItems`
  devuelve `[]` mientras `pendingSignature !== signature`, para no pintar filas de
  otra firma durante un fetch en vuelo.
- `stale` **no es reactivo**: invalidar solo marca la lista para el próximo
  `fetch`. Si la tab sigue montada con la misma firma, no se re-consulta sola.
- Los contadores (`offset`, `total`, `hasMore`) se mantienen alineados cuando se
  poda una fila, para que el siguiente `loadMore` pida el `OFFSET` correcto.

## 1. Ciclo de vida de una lista (`PaginationResource`)

```mermaid

```

```mermaid
flowchart TD
    E["$effect de la tab / evento de UI"] --> F["fetchX(params)"]
    F --> P["PaginationResource.fetch(params)"]
    P --> Q{"force? o stale? o firma distinta?"}
    Q -- "no (cache hit)" --> HIT["return<br/>visibleItems = items"]
    Q -- "sí" --> L["loading = true<br/>pendingSignature = firma"]
    L --> IPC["fetchPage → webStore invoke<br/>(Rust / SQLite)"]
    IPC --> MAP["map + resolveMediaSrc<br/>(thumbnail, profilePicture)"]
    MAP --> OK{"fetchId vigente?"}
    OK -- "no" --> DROP["descartar respuesta"]
    OK -- "sí" --> SET["items = page<br/>applyPage(offset, total, hasMore)<br/>signature = firma · stale = false"]
    SET --> HIT
    P -. "error" .-> FB["pendingSignature = signature<br/>(vuelve a la última lista buena)"]
    LM["loadMore()"] --> PG["paginate(): offset actual<br/>items = [...items, ...page]"]
    PG --> SET
```

## 2. Lectura: recursos del store

```mermaid
flowchart LR
    subgraph Cache["articleCacheStore"]
        PR["profiles<br/>(categoryIds, card)"]
        DO["domains"]
        AR["articles<br/>(facets: categorías, perfiles, dominios, fecha, raw, favorito)"]
        MU["music<br/>(categoría fija)"]
        RA["raw<br/>(onlyRawText fijo)"]
        CA["categoryArticles<br/>(categoría, favorito)"]
        PA["profileArticlesResources<br/>SvelteMap por id de perfil"]
        CP["categoryPages<br/>SvelteMap + stale propia"]
    end
    T1["ProfilesTab"] --> PR
    T2["DomainsTab"] --> DO
    T3["ArticlesTab"] --> AR
    T4["MusicTab"] --> MU
    T5["RawTab"] --> RA
    T6["página de perfil / CategoryCard"] --> PA
    T6 --> CA
    T7["CategoriesTab"] --> CP
```

Cada recurso guarda su propia `params`, firma, `items`, `offset`, `total` y
`hasMore`: son cachés independientes entre tabs.

## 3. Actualización y borrado

```mermaid
flowchart TD
    A["Acción"] --> B{"¿Qué cambió?"}
    B -- "terminó un run" --> I1["articleManager: articleCacheStore.invalidate()"]
    B -- "se drenó la cola" --> R1["refreshAfterRuns()"]
    B -- "fetch/refresh de perfil" --> R2["refreshProfiles() / refreshDomains()"]
    B -- "favorito" --> U1["setArticleFavorite / setProfileFavorite"]
    B -- "pegar URL / toolbar del artículo" --> I2["articleCacheStore.invalidate()"]
    B -- "borrar perfil o dominio" --> D1["deleteProfileById → removeProfile(id)"]
    B -- "borrar artículos" --> D2["deleteArticlesByUrls → removeArticlesByUrls(urls)"]

    I1 --> S["stale = true (NO reactivo)"]
    I2 --> S
    S --> N["El próximo fetch con la misma firma re-consulta:<br/>al remontar la tab o al cambiar params"]

    R1 --> RL["refreshLoaded() en cada recurso cargado"]
    R2 --> RL
    RL --> W["ventana cargada:<br/>vacía → page 1 · ≤1 página → pageSize · paginada → items.length"]

    U1 --> PAT["persistir primero (invoke)<br/>si ok: patch en sitio de todas las listas<br/>+ poda de membresía si onlyFavorites"]

    D1 --> P1["poda local + contadores"]
    D2 --> P1
    P1 --> PD["articles · music · raw · categoryArticles · per-profile<br/>cards en profiles/domains · categoryPages · rawSearchResults"]
    PD --> INV["profiles/domains/categorías quedan stale<br/>(lo no cargado se corrige al próximo fetch)"]
```

## 4. Cachés de `webStore`

Son otro nivel: viven en `src/stores/webStore.ts`, no en el store de listas.

```mermaid
flowchart LR
    W["webStore"] --> C1["_cachedProfiles<br/>getProfiles() sin opciones"]
    W --> C2["_cachedProfilesByKind<br/>solo { kind }"]
    W --> C3["_profileSummaryById"]
    W --> C4["thumbnailByUrl<br/>(no expira en la sesión)"]
    X["invalidateProfilesCache()"] --> C1
    X --> C2
    X --> C3
```
