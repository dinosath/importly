# Development Guide

Technical reference for working on Importly.

## Architecture

```
┌─────────────┐     ┌──────────────────────────────────────────┐     ┌────────────┐
│  Frontend    │────▶│  Axum REST API + SSE                     │────▶│ PostgreSQL │
│  (Web Comp.) │     │  POST /parse ─▶ auto-detect format       │     │            │
│              │     │  POST /imports ─▶ spawn pipeline task     │     │            │
│              │◀────│  GET  /imports/:id/stream ─▶ SSE progress │     │            │
└─────────────┘     └──────────────────────────────────────────┘     └────────────┘
                                    │
                           ┌────────┴────────┐
                           │    Pipeline      │
                           │ parse (multi-fmt)│
                           │ normalize (jaq)  │
                           │ validate         │
                           │ transform        │
                           │ persist          │
                           └─────────────────┘
```

### Pipeline Stages

1. **Parse** — Auto-detect format (JSON, CSV, XML, YAML) and convert to a uniform JSON array of objects. Extract schema (field names, types, sample values).
2. **Normalize** — Apply optional jaq filter to reshape records (rename fields, flatten nested data, select subsets).
3. **Validate** — Each record passes through the entity handler's `validate()` method. Failures are recorded as `import_errors` rows; the record is skipped.
4. **Transform** — (extensible slot; currently identity) — future home for computed fields, enrichment, etc.
5. **Persist** — Each valid record is written to the database via the handler's `persist()` method in configurable batches.

The pipeline runs asynchronously via `tokio::spawn`. The caller can poll `GET /imports/:id` for status or subscribe to `GET /imports/:id/stream` for real-time SSE progress events.

## Backend

### Tech Stack

| Crate | Version | Purpose |
|-------|---------|---------|
| `axum` | 0.8 | HTTP framework (with multipart support) |
| `tokio` | 1 | Async runtime |
| `tokio-stream` | 0.1 | SSE stream adapters |
| `async-stream` | 0.3 | Async stream generator macro |
| `sqlx` | 0.8 | PostgreSQL driver + migrations |
| `jaq-all` | 0.1 | jaq v3.0 — jq-compatible JSON filter engine |
| `csv` | 1 | CSV parsing |
| `quick-xml` | 0.37 | XML parsing |
| `serde_yaml` | 0.9 | YAML parsing |
| `tower-http` | 0.6 | CORS + static file serving |
| `serde` / `serde_json` | 1 | Serialization |
| `tracing` | 0.1 | Structured logging |

### Configuration (Environment Variables)

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | `postgres://importly:importly@localhost:5432/importly` | PostgreSQL connection string |
| `HOST` | `0.0.0.0` | Bind address |
| `PORT` | `3000` | Bind port |
| `STATIC_DIR` | *(none)* | Path to static frontend assets (e.g. `packages/importly-core/dist`) |

### Adding a New Entity Handler

Implement the `ImportHandler` trait in `crates/importly-server/src/handler.rs`:

```rust
pub struct OrderHandler;

#[async_trait]
impl ImportHandler for OrderHandler {
    fn entity(&self) -> &'static str { "Order" }

    fn fields(&self) -> Vec<EntityField> {
        vec![
            EntityField { name: "order_id".into(), field_type: "string".into(), required: true },
            EntityField { name: "total".into(),    field_type: "number".into(), required: true },
            EntityField { name: "status".into(),   field_type: "string".into(), required: false },
        ]
    }

    fn validate(&self, value: &serde_json::Value) -> Result<(), Vec<String>> {
        let mut errors = Vec::new();
        if value.get("order_id").is_none() {
            errors.push("order_id is required".into());
        }
        if errors.is_empty() { Ok(()) } else { Err(errors) }
    }

    async fn persist(&self, value: serde_json::Value, pool: &PgPool) -> Result<(), String> {
        let order_id = value["order_id"].as_str().unwrap_or_default();
        sqlx::query("INSERT INTO orders (id, order_id) VALUES ($1, $2)")
            .bind(Uuid::new_v4())
            .bind(order_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}
```

The `fields()` method returns `Vec<EntityField>` describing the entity's schema. Each field has a `name`, `field_type` (string, number, boolean, etc.), and `required` flag. This metadata powers the wizard's mapping UI and the `GET /entities` endpoint.

Then register it in `AppState::new()` inside `state.rs`:

```rust
let state = AppState::new(pool);
// state.handlers already contains "Customer" → CustomerHandler
// Add more:
// state.handlers.insert("Order".into(), Arc::new(OrderHandler));
```

### jaq Filter Integration

Filters are compiled and executed in `crates/importly-server/src/filter.rs`. Key functions:

- **`apply_filter(input, filter_str)`** — Entry point. If no filter is provided, arrays pass through unchanged and objects are wrapped in a vec.
- **`apply_jaq_filter(input, filter_str)`** — Compiles the filter using `jaq_all::compile_with()` with standard definitions (`jaq_all::defs()`) and base functions (`data::base_funs()`). Runs via `data::run()`.
- **`compile_filter(code)`** — Compiles a jaq expression string into a `data::Filter`.
- **`val_to_serde(val, runner)`** — Converts jaq's internal `Val` type back to `serde_json::Value` by round-tripping through JSON text.

jaq uses its own value type (`jaq_all::json::Val`). Input is serialized to JSON text, parsed into jaq values, processed, then serialized back. The `Vars` parameter uses `Default::default()` (empty variable bindings).

### Multi-Format Parser

The parser module (`crates/importly-server/src/parser.rs`) handles automatic format detection and conversion to a uniform JSON array of objects.

#### Format Detection

`detect_format(text)` inspects the input to determine the format:

| Priority | Heuristic | Format |
|----------|-----------|--------|
| 1 | Starts with `{` or `[` | JSON |
| 2 | Starts with `<` | XML |
| 3 | Contains `: ` or starts with `---` | YAML |
| 4 | Fallback | CSV |

#### Parsing

`parse_data(text, format)` converts text into `serde_json::Value` (always an array of objects):

- **JSON** — `serde_json::from_str`; single objects are wrapped in an array.
- **CSV** — Header row defines field names. Values are auto-typed: numbers → `f64`, `true`/`false` → bool, everything else → string.
- **XML** — Event-based parsing via `quick-xml`. Child elements of the root become records; nested text nodes become field values.
- **YAML** — `serde_yaml::from_str`; single objects are wrapped.

#### Schema Extraction

`extract_schema(data)` scans the parsed array and returns `Vec<FieldInfo>`:

```rust
pub struct FieldInfo {
    pub name: String,       // field name
    pub field_type: String, // "string", "number", "boolean", "null", "object", "array"
    pub sample: Option<String>, // first non-null value
}
```

#### Filter Generation

`generate_filter_from_mappings(mappings, is_array)` builds a jaq expression from source→target field mappings:

```rust
// Input:  [("full_name", "name"), ("contact", "email")]
// Output: ".[] | {name: .full_name, email: .contact}"  (if is_array=true)
//         "{name: .full_name, email: .contact}"         (if is_array=false)
```

### Database Schema

Managed via SQLx migrations in `crates/importly-server/migrations/`.

**Tables:**

- `import_jobs` — tracks each import: status (`pending` → `processing` → `completed`/`failed`), progress counters, attached data, filter, options.
- `import_errors` — per-row validation or persistence errors linked to a job.
- `customers` — sample target table for the `CustomerHandler`.

Run migrations manually:

```sh
cargo sqlx migrate run --source crates/importly-server/migrations
```

Or they auto-run at server startup via `sqlx::migrate!().run(&pool)`.

### API Details

#### `POST /api/parse`

Parse multi-format input data, auto-detect format, and extract schema.

```json
{
  "data": "name,email\nAlice,alice@example.com\nBob,bob@example.com",
  "format": null
}
```

- `data` (required) — raw text in JSON, CSV, XML, or YAML format
- `format` (optional) — force a specific format (`"json"`, `"csv"`, `"xml"`, `"yaml"`); omit for auto-detection

Response:

```json
{
  "format": "csv",
  "data": [
    {"name": "Alice", "email": "alice@example.com"},
    {"name": "Bob", "email": "bob@example.com"}
  ],
  "schema": [
    {"name": "name", "field_type": "string", "sample": "Alice"},
    {"name": "email", "field_type": "string", "sample": "alice@example.com"}
  ],
  "row_count": 2
}
```

#### `GET /api/entities`

List all registered entity types and their field definitions.

Response:

```json
[
  {
    "name": "Customer",
    "fields": [
      {"name": "name", "field_type": "string", "required": true},
      {"name": "email", "field_type": "string", "required": true},
      {"name": "external_id", "field_type": "string", "required": false}
    ]
  }
]
```

#### `POST /api/generate-filter`

Generate a jaq filter expression from UI field mappings.

```json
{
  "mappings": [
    {"source": "full_name", "target": "name"},
    {"source": "contact", "target": "email"}
  ],
  "is_array": true
}
```

Response:

```json
{
  "filter": ".[] | {name: .full_name, email: .contact}"
}
```

#### `POST /api/imports`

Create a new import job.

```json
{
  "entity": "Customer",
  "source_type": "json",
  "data": [ ... ],
  "filter": ".[] | {name, email}",
  "options": {
    "dry_run": false,
    "batch_size": 100
  }
}
```

- `entity` (required) — must match a registered handler name
- `data` — inline JSON payload; alternatively upload via `/upload`
- `filter` — jaq expression applied during normalize
- `options.batch_size` — defaults to 100
- `options.dry_run` — validate without persisting

#### `POST /api/imports/preview`

Dry-run normalize + validate. Returns transformed records and any validation errors.

```json
{
  "data": [ ... ],
  "filter": ".[] | {name, email}",
  "entity": "Customer"
}
```

Response:

```json
{
  "preview": [ { "name": "Alice", "email": "alice@example.com" } ],
  "validation_errors": [ { "row_index": 1, "errors": ["email must contain @"] } ]
}
```

#### `POST /api/imports/:id/start`

Kick off async processing. Optionally override the filter:

```json
{ "filter": ".[] | select(.active)" }
```

#### `GET /api/imports/:id`

Returns job status and progress:

```json
{
  "id": "...",
  "entity": "Customer",
  "status": "completed",
  "progress": 1.0,
  "total": 50,
  "processed": 48,
  "failed": 2,
  "created_at": "...",
  "updated_at": "..."
}
```

#### `GET /api/imports/:id/errors`

```json
[
  { "row_index": 3, "error_message": "email is required" }
]
```

#### `GET /api/imports/:id/stream`

Server-Sent Events endpoint for real-time import progress. Returns `text/event-stream` with periodic JSON events:

```
data: {"status":"processing","total":100,"processed":25,"failed":0,"progress":0.25}

data: {"status":"processing","total":100,"processed":50,"failed":1,"progress":0.50}

data: {"status":"completed","total":100,"processed":98,"failed":2,"progress":1.0}
```

The stream polls the job status every 500ms and closes automatically when the job reaches `completed` or `failed` status. Connect with `EventSource` in the browser or `curl -N` from the CLI.

## Frontend

### Tech Stack

- **TypeScript** — compiled by Vite
- **Web Components** — native Custom Elements with Shadow DOM (no framework)
- **Vite 6** — dev server + build

### Package: `@importly/core`

Published as an ES module (`"type": "module"`). The `dist/` folder contains the compiled JS, type declarations, and an `index.html` entry point for standalone use.

**Exports:**

```typescript
// Components (auto-register as custom elements on import)
ImportlyWizard    // <importly-wizard>
ImportlyPreview   // <importly-preview>
ImportlyStatus    // <importly-status>
ImportlyErrors    // <importly-errors>

// API client
ImportlyClient    // Typed fetch/EventSource wrapper

// Types
ImportJob, ImportJobStatus, ImportError, PreviewResult,
ParseResult, FieldInfo, EntityInfo, FieldMapping, ImportProgressEvent
```

### Components

| Element | File | Description |
|---------|------|-------------|
| `<importly-wizard>` | `importly-wizard.ts` | 4-step import wizard: Data → Entity → Mapping → Import |
| `<importly-preview>` | `importly-preview.ts` | Standalone preview table |
| `<importly-status>` | `importly-status.ts` | Job status with auto-polling progress bar |
| `<importly-errors>` | `importly-errors.ts` | Error list for a job |

All components accept an `api-url` attribute to set the API endpoint (defaults to `window.location.origin`).

### Wizard Steps

**Step 1 — Data Input:**
- Two tabs: Paste (textarea) or File upload (drag-and-drop)
- Input is parsed automatically with a 400ms debounce
- Displays detected format badge, extracted schema as field tags, and row count

**Step 2 — Entity Selection:**
- Dropdown populated from `GET /api/entities`
- Shows the selected entity's field table (name, type, required)
- Toggle between Create and Update operation modes
- Auto-populates mapping rows when source/target field names match

> The wizard has no built-in entity definitions. On advancing to Step 2 it calls
> `this.client.getEntities()` which hits `GET /api/entities`. The backend iterates
> over all handlers registered in `AppState.handlers` and returns each handler's
> `entity()` name and `fields()` metadata. To add a new entity to the wizard,
> implement `ImportHandler` in Rust and register it in `AppState::new()`:
>
> ```rust
> // handler.rs — define entity name and field schema
> impl ImportHandler for ProductHandler {
>     fn entity(&self) -> &'static str { "Product" }
>     fn fields(&self) -> Vec<EntityField> {
>         vec![
>             EntityField { name: "sku".into(),   field_type: "string".into(), required: true },
>             EntityField { name: "title".into(), field_type: "string".into(), required: true },
>             EntityField { name: "price".into(), field_type: "number".into(), required: false },
>         ]
>     }
>     fn validate(&self, value: &serde_json::Value) -> Result<(), Vec<String>> { /* ... */ }
>     async fn persist(&self, value: serde_json::Value, pool: &PgPool) -> Result<(), String> { /* ... */ }
> }
>
> // state.rs — register it; the wizard picks it up automatically
> state.handlers.insert("Product".into(), Arc::new(ProductHandler));
> ```
>
> The `fields()` return value directly populates the entity field table in the UI
> and drives the auto-matching logic in Step 3.

**Step 3 — Field Mapping:**
- **Simple mode** — each target field gets a dropdown of source fields
- **Advanced mode** — manual jaq filter editing in a textarea
- "Generate" button converts simple mappings to a jaq expression
- Preview button triggers `POST /api/imports/preview` and shows results

**Step 4 — Import:**
- Preview table showing up to 20 transformed rows
- Validation warning list
- "Start Import" button creates the job and kicks off processing
- Real-time progress via SSE (`GET /api/imports/:id/stream`)
- Final stats: total, processed, failed
- Error list (up to 10 items shown)
- "New Import" button resets the wizard

### API Client

`api-client.ts` exports `ImportlyClient` with typed methods for every API endpoint:

| Method | Endpoint | Description |
|--------|----------|-------------|
| `parse(data, format?)` | `POST /api/parse` | Parse and detect format |
| `getEntities()` | `GET /api/entities` | List entity types |
| `generateFilter(mappings, isArray)` | `POST /api/generate-filter` | Generate jaq filter |
| `createImport(body)` | `POST /api/imports` | Create import job |
| `preview(body)` | `POST /api/imports/preview` | Dry-run preview |
| `uploadFile(jobId, file)` | `POST /api/imports/:id/upload` | Multipart file upload |
| `startImport(jobId, filter?)` | `POST /api/imports/:id/start` | Start processing |
| `getStatus(jobId)` | `GET /api/imports/:id` | Poll job status |
| `getErrors(jobId)` | `GET /api/imports/:id/errors` | Fetch error list |
| `streamImport(jobId, onEvent, onDone)` | `GET /api/imports/:id/stream` | SSE progress stream |

### Development

```sh
cd packages/importly-core
npm install
npm run dev        # Vite dev server with /api proxy to localhost:3000
npm run build      # Production build → dist/
```

The Vite dev server proxies `/api` requests to `http://localhost:3000`, so run the Rust server alongside.

## Testing

### Unit Tests

```sh
cargo test
```

Tests the following modules:
- **`filter.rs`** — 6 cases: identity filter, field selection, array flattening, no-filter passthrough, single object wrapping, and error handling.
- **`parser.rs`** — 9 cases: JSON/CSV/XML/YAML parsing, format auto-detection, schema extraction, and jaq filter generation from mappings.

### Integration Tests

Playwright tests in `tests/integration/` exercise the full stack inside Docker: API endpoints + UI wizard + PostgreSQL.

```sh
cd tests/integration
npm install
npx playwright install chromium

# Run tests (builds and starts Docker containers automatically)
npm test

# Or all-in-one (setup + test + teardown)
npm run test:ci
```

The test setup uses `docker-compose.test.yml` which:
1. Starts a PostgreSQL 16 container on port 5433 (tmpfs for speed, no persistent volume).
2. Builds the full-stack Docker image (Rust backend + frontend) via `docker/fullstack.Dockerfile`.
3. Starts the app container on port 3001 with `DATABASE_URL` pointing to the test DB.
4. Playwright's `webServer` config waits for the health check before running tests.

**Test matrix** (14 tests):

| Group | Tests | What's covered |
|-------|-------|----------------|
| Parse API | 4 | JSON, CSV, YAML, XML format detection and parsing |
| Entities API | 1 | List entity types with field metadata |
| Generate Filter API | 1 | jaq filter generation from mappings |
| Import API | 5 | Preview, validation errors, full lifecycle, filtered imports, error recording |
| SSE Streaming | 1 | Real-time progress events via `GET /imports/:id/stream` |
| Wizard UI | 2 | Full CSV and JSON import flows through the web component (Shadow DOM) |

> **Note:** When running locally, Playwright reuses an existing server if one is already running on port 3001 (`reuseExistingServer: !process.env.CI`). If you've changed backend code, tear down old containers first: `docker-compose -f docker-compose.test.yml down -v`.

## Docker

### Development

```sh
docker-compose up -d          # PostgreSQL on port 5432
cargo run -p importly-server   # Server on port 3000
```

### Production Image

```sh
docker build -t importly .
docker run -p 3000:3000 \
  -e DATABASE_URL=postgres://... \
  -e STATIC_DIR=/app/static \
  importly
```

The Dockerfile uses a multi-stage build: compile in `rust` image, copy the binary into `debian:bookworm-slim`.
