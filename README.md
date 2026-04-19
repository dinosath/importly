# Importly

A pluggable data-import framework with a **parse → normalize → validate → transform → persist** pipeline. Ships as a Rust/Axum backend crate and a framework-agnostic Web Component frontend library (`@importly/core`). Uses [jaq](https://github.com/01mf02/jaq) (v3.0) for jq-compatible JSON filtering.

## Features

- **Multi-format input** — auto-detect and parse JSON, CSV, XML, and YAML with schema extraction
- **jaq filters** — transform and reshape data before import using jq-compatible expressions; generate filters from a visual mapping UI or write them by hand
- **Preview mode** — dry-run the pipeline (normalize + validate) without persisting
- **Batched processing** — configurable batch size for large imports
- **Pluggable entity handlers** — implement the `ImportHandler` trait to add new entity types with custom validation, field definitions, and persistence logic
- **Async job processing** — imports run in the background; poll status via REST or receive real-time updates via Server-Sent Events (SSE)
- **Web Components** — framework-agnostic UI (`<importly-wizard>`, `<importly-preview>`, `<importly-status>`, `<importly-errors>`) that works in any HTML page or framework
- **Multipart upload** — attach data as a file or paste it inline

## Quick Start

### Prerequisites

- [Rust](https://rustup.rs/) (stable)
- [Node.js](https://nodejs.org/) ≥ 18
- [Docker](https://docs.docker.com/get-docker/) + docker-compose

### 1. Start PostgreSQL

```sh
docker-compose up -d
```

### 2. Build & run the server

```sh
cargo run -p importly-server
```

The server starts on `http://localhost:3000` by default. Override with `HOST` and `PORT` env vars.

### 3. Build the frontend

```sh
cd packages/importly-core
npm install
npm run build
```

Then set `STATIC_DIR` to serve the built assets:

```sh
STATIC_DIR=packages/importly-core/dist cargo run -p importly-server
```

Open `http://localhost:3000` for the import wizard UI.

## Using the Frontend Library

The `@importly/core` package provides four Web Components that work in any HTML page, regardless of framework.

### Install

```sh
npm install @importly/core
```

### Drop-in Wizard

The simplest integration — one element, full import flow:

```html
<importly-wizard api-url="/api"></importly-wizard>
<script type="module">
  import '@importly/core';
</script>
```

The wizard guides users through four steps:

1. **Data** — paste or upload JSON / CSV / XML / YAML; format is auto-detected, schema is extracted, and a preview of field names + types is shown.
2. **Entity** — pick a target entity type (e.g. Customer) and see its expected fields. Choose between Create and Update modes.
3. **Mapping** — map source fields to target fields via dropdowns (simple mode) or write a jaq filter directly (advanced mode). Auto-matching is applied when field names coincide.
4. **Import** — review a preview table, start the import, and watch real-time progress via SSE streaming.

> **How entities are declared:** The wizard does not define entity types itself — it fetches them dynamically from the backend via `GET /api/entities` when the user advances to Step 2. Each entity is declared server-side by implementing the `ImportHandler` trait and registering it in `AppState`:
>
> ```rust
> // 1. Define the handler with entity name + field schema
> impl ImportHandler for ProductHandler {
>     fn entity(&self) -> &'static str { "Product" }
>     fn fields(&self) -> Vec<EntityField> {
>         vec![
>             EntityField { name: "sku".into(),   field_type: "string".into(), required: true },
>             EntityField { name: "title".into(), field_type: "string".into(), required: true },
>             EntityField { name: "price".into(), field_type: "number".into(), required: false },
>         ]
>     }
>     // ... validate() and persist()
> }
>
> // 2. Register it — the wizard picks it up automatically
> state.handlers.insert("Product".into(), Arc::new(ProductHandler));
> ```
>
> See [Using the Axum Backend as a Library](#using-the-axum-backend-as-a-library) for a complete implementation.

### Individual Components

Use the pieces independently when you need more control:

```html
<!-- Standalone preview table -->
<importly-preview api-url="/api"></importly-preview>

<!-- Job status tracker with progress bar (polls automatically) -->
<importly-status api-url="/api" job-id="<uuid>"></importly-status>

<!-- Error list for a completed job -->
<importly-errors api-url="/api" job-id="<uuid>"></importly-errors>
```

All components accept an `api-url` attribute pointing to the Importly API root (defaults to `window.location.origin`).

### TypeScript API Client

For programmatic use, import the typed client directly:

```typescript
import { ImportlyClient } from '@importly/core';
import type { ParseResult, EntityInfo, FieldMapping, ImportProgressEvent } from '@importly/core';

const client = new ImportlyClient('/api');

// Parse multi-format data (auto-detect or specify format)
const parsed: ParseResult = await client.parse(csvString);
console.log(parsed.format, parsed.schema, parsed.row_count);

// List available entity types and their fields
const entities: EntityInfo[] = await client.getEntities();

// Generate a jaq filter from UI mappings
const { filter } = await client.generateFilter(
  [{ source: 'full_name', target: 'name' }, { source: 'contact', target: 'email' }],
  true // is_array
);

// Full import lifecycle
const job = await client.createImport({ entity: 'Customer', data: parsed.data });
await client.startImport(job.id);

// Stream real-time progress via SSE
client.streamImport(job.id,
  (event: ImportProgressEvent) => console.log(`${event.processed}/${event.total}`),
  () => console.log('done')
);
```

### Exported Types

```typescript
// Data parsing
ParseResult    // { format, data, schema, row_count }
FieldInfo      // { name, field_type, sample }

// Entity metadata
EntityInfo     // { name, fields: EntityField[] }
FieldMapping   // { source, target }

// Import lifecycle
ImportJob       // { id, entity, status, progress, total, processed, failed, ... }
ImportJobStatus // 'pending' | 'processing' | 'completed' | 'failed'
ImportError     // { row_index, error_message }
PreviewResult   // { preview, validation_errors }
ImportProgressEvent // { status, total, processed, failed, progress }
```

## Using the Axum Backend as a Library

The `importly-server` crate exposes its modules publicly, so you can embed the import engine in your own Axum application.

### Depend on the crate

```toml
[dependencies]
importly-server = { path = "crates/importly-server" }
```

### Implement a custom handler

Every entity type implements the `ImportHandler` trait:

```rust
use async_trait::async_trait;
use importly_server::handler::{ImportHandler, EntityField};
use sqlx::PgPool;

pub struct OrderHandler;

#[async_trait]
impl ImportHandler for OrderHandler {
    fn entity(&self) -> &'static str { "Order" }

    fn fields(&self) -> Vec<EntityField> {
        vec![
            EntityField { name: "order_id".into(), field_type: "string".into(), required: true },
            EntityField { name: "total".into(),    field_type: "number".into(), required: true },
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
        sqlx::query("INSERT INTO orders (id, order_id, total) VALUES ($1, $2, $3)")
            .bind(uuid::Uuid::new_v4())
            .bind(value["order_id"].as_str().unwrap_or_default())
            .bind(value["total"].as_f64().unwrap_or(0.0))
            .execute(pool).await.map_err(|e| e.to_string())?;
        Ok(())
    }
}
```

### Register it and mount the router

```rust
use std::sync::Arc;
use importly_server::state::AppState;

let mut state = AppState::new(pool);
state.handlers.insert("Order".into(), Arc::new(OrderHandler));
// AppState already includes "Customer" → CustomerHandler by default
```

### Use the parser and filter modules directly

```rust
use importly_server::parser::{detect_format, parse_data, extract_schema, generate_filter_from_mappings};
use importly_server::filter::apply_filter;

// Auto-detect and parse any supported format
let format = detect_format(raw_text);           // Json | Csv | Xml | Yaml
let data   = parse_data(raw_text, format)?;     // -> serde_json::Value (array of objects)
let schema = extract_schema(&data);             // -> Vec<FieldInfo> { name, field_type, sample }

// Generate a jaq filter from field mappings
let filter = generate_filter_from_mappings(
    &[("full_name", "name"), ("contact", "email")],
    true, // input is an array
);

// Apply a jaq filter to JSON data
let records = apply_filter(data, Some(&filter))?;
```

## API Overview

All endpoints are prefixed with `/api`.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Health check |
| `POST` | `/parse` | Parse multi-format data, detect format, extract schema |
| `GET` | `/entities` | List registered entity types and their fields |
| `POST` | `/generate-filter` | Generate a jaq filter from field mappings |
| `POST` | `/imports` | Create a new import job |
| `POST` | `/imports/preview` | Preview filter + validation (no persist) |
| `GET` | `/imports/:id` | Get job status and progress |
| `POST` | `/imports/:id/upload` | Upload data via multipart |
| `POST` | `/imports/:id/start` | Start processing the job |
| `GET` | `/imports/:id/errors` | List validation/persist errors |
| `GET` | `/imports/:id/stream` | SSE stream of real-time import progress |

### Example: parse CSV data

```sh
curl -X POST http://localhost:3000/api/parse \
  -H 'Content-Type: application/json' \
  -d '{
    "data": "name,email\nAlice,alice@example.com\nBob,bob@example.com"
  }'
```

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

### Example: create and run an import

```sh
# Create a job with inline data
curl -X POST http://localhost:3000/api/imports \
  -H 'Content-Type: application/json' \
  -d '{
    "entity": "Customer",
    "data": [
      {"name": "Alice", "email": "alice@example.com"},
      {"name": "Bob", "email": "bob@example.com"}
    ]
  }'

# Start the import (use the job_id from the response)
curl -X POST http://localhost:3000/api/imports/<job_id>/start \
  -H 'Content-Type: application/json' \
  -d '{}'

# Check status
curl http://localhost:3000/api/imports/<job_id>
```

### Example: preview with a jaq filter

```sh
curl -X POST http://localhost:3000/api/imports/preview \
  -H 'Content-Type: application/json' \
  -d '{
    "entity": "Customer",
    "filter": ".[] | {name: .full_name, email: .contact}",
    "data": [
      {"full_name": "Alice", "contact": "alice@example.com"},
      {"full_name": "Bob", "contact": "bob@example.com"}
    ]
  }'
```

### Example: stream import progress (SSE)

```sh
curl -N http://localhost:3000/api/imports/<job_id>/stream
```

```
data: {"status":"processing","total":100,"processed":25,"failed":0,"progress":0.25}

data: {"status":"processing","total":100,"processed":50,"failed":1,"progress":0.50}

data: {"status":"completed","total":100,"processed":98,"failed":2,"progress":1.0}
```

## Project Structure

```
importly/
├── crates/
│   └── importly-server/       # Rust backend (also usable as a library crate)
│       ├── migrations/         # SQLx PostgreSQL migrations
│       └── src/
│           ├── main.rs         # Axum server setup + route wiring
│           ├── lib.rs          # Public module exports
│           ├── routes.rs       # API endpoint handlers
│           ├── pipeline.rs     # normalize → validate → persist pipeline
│           ├── filter.rs       # jaq filter compilation & execution
│           ├── parser.rs       # Multi-format parser (JSON/CSV/XML/YAML)
│           ├── handler.rs      # ImportHandler trait + CustomerHandler
│           ├── db.rs           # Database queries (SQLx)
│           ├── models.rs       # Request/response types
│           ├── state.rs        # Shared app state + handler registry
│           └── error.rs        # Error types with HTTP status mapping
├── packages/
│   └── importly-core/          # @importly/core — Web Component frontend
│       └── src/
│           ├── importly-wizard.ts    # 4-step import wizard
│           ├── importly-preview.ts   # Preview component
│           ├── importly-status.ts    # Job status tracker
│           ├── importly-errors.ts    # Error display
│           ├── api-client.ts         # Typed API client
│           └── index.ts              # Public exports
├── tests/
│   └── integration/            # Playwright end-to-end tests
├── docker-compose.yml          # Dev PostgreSQL
└── Dockerfile                  # Production multi-stage image
```

## Running Tests

```sh
# Unit tests (parser, filter, handler modules)
cargo test

# Integration tests (requires Docker)
cd tests/integration
npm install
npx playwright install chromium
npm run test:ci
```

**Test coverage** (14 integration tests):
- Parse API — JSON, CSV, YAML, XML format detection and parsing
- Entities API — list entity types with field metadata
- Generate Filter API — jaq filter generation from mappings
- Import API — preview, validation errors, full lifecycle, filtered imports, error recording
- SSE Streaming — real-time progress events
- Wizard UI — full CSV and JSON import flows through the web component

## License

See [LICENSE](LICENSE).
