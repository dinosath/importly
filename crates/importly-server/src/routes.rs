use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Multipart, Path, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::Json;
use tokio_stream::StreamExt;
use uuid::Uuid;

use crate::db;
use crate::error::AppError;
use crate::models::*;
use crate::parser;
use crate::pipeline;
use crate::state::AppState;

type AppStateRef = Arc<AppState>;

/// POST /api/parse — detect format, parse data, extract schema
pub async fn parse_data(
    Json(req): Json<ParseRequest>,
) -> Result<Json<ParseResponse>, AppError> {
    let format = req.format.unwrap_or_else(|| parser::detect_format(&req.data));
    let data = parser::parse_data(&req.data, format)?;
    let schema = parser::extract_schema(&data);
    let row_count = data.as_array().map_or(0, |a| a.len());
    Ok(Json(ParseResponse {
        format,
        data,
        schema,
        row_count,
    }))
}

/// GET /api/entities — list available entity types and their fields
pub async fn list_entities(
    State(state): State<AppStateRef>,
) -> Json<Vec<EntityInfo>> {
    let entities: Vec<EntityInfo> = state
        .handlers
        .iter()
        .map(|(name, handler)| EntityInfo {
            name: name.clone(),
            fields: handler.fields(),
        })
        .collect();
    Json(entities)
}

/// POST /api/generate-filter — generate jaq filter from field mappings
pub async fn generate_filter(
    Json(req): Json<GenerateFilterRequest>,
) -> Json<GenerateFilterResponse> {
    let mappings: Vec<(String, String)> = req
        .mappings
        .into_iter()
        .map(|m| (m.source, m.target))
        .collect();
    let filter = parser::generate_filter_from_mappings(&mappings, req.is_array);
    Json(GenerateFilterResponse { filter })
}

/// POST /api/imports
pub async fn create_import(
    State(state): State<AppStateRef>,
    Json(req): Json<CreateImportRequest>,
) -> Result<Json<CreateImportResponse>, AppError> {
    if state.get_handler(&req.entity).is_none() {
        return Err(AppError::BadRequest(format!(
            "Unknown entity: {}",
            req.entity
        )));
    }

    let job_id = Uuid::new_v4();

    db::create_job(
        &state.pool,
        job_id,
        &req.entity,
        req.filter.as_deref(),
        &req.source_type,
        req.options.dry_run,
        req.options.batch_size,
        req.data.as_ref(),
    )
    .await?;

    Ok(Json(CreateImportResponse {
        job_id,
        status: "pending".to_string(),
    }))
}

/// POST /api/imports/:id/upload
pub async fn upload_data(
    State(state): State<AppStateRef>,
    Path(id): Path<Uuid>,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, AppError> {
    let _job = db::get_job(&state.pool, id).await?;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        if field.name() == Some("file") {
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            let text =
                String::from_utf8(bytes.to_vec()).map_err(|e| AppError::BadRequest(e.to_string()))?;
            let data: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| AppError::BadRequest(e.to_string()))?;

            db::update_job_data(&state.pool, id, &data).await?;

            return Ok(Json(serde_json::json!({ "status": "uploaded" })));
        }
    }

    Err(AppError::BadRequest("No file field found".into()))
}

/// POST /api/imports/:id/start
pub async fn start_import(
    State(state): State<AppStateRef>,
    Path(id): Path<Uuid>,
    Json(req): Json<StartImportRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    let job = db::get_job(&state.pool, id).await?;

    if job.status != "pending" {
        return Err(AppError::BadRequest(format!(
            "Job is in '{}' state, expected 'pending'",
            job.status
        )));
    }

    if req.filter.is_some() {
        db::update_job_filter(&state.pool, id, req.filter.as_deref()).await?;
    }

    let handler = state
        .get_handler(&job.entity)
        .ok_or_else(|| AppError::BadRequest(format!("Unknown entity: {}", job.entity)))?;

    let pool = state.pool.clone();
    tokio::spawn(async move {
        if let Err(e) = pipeline::process_job(pool.clone(), id, handler.as_ref()).await {
            tracing::error!("Import job {id} failed: {e}");
            let _ = db::update_job_status(&pool, id, "failed").await;
        }
    });

    Ok(Json(serde_json::json!({ "status": "processing" })))
}

/// GET /api/imports/:id
pub async fn get_import(
    State(state): State<AppStateRef>,
    Path(id): Path<Uuid>,
) -> Result<Json<ImportJobResponse>, AppError> {
    let job = db::get_job(&state.pool, id).await?;
    Ok(Json(job.into()))
}

/// GET /api/imports/:id/errors
pub async fn get_import_errors(
    State(state): State<AppStateRef>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<ImportErrorResponse>>, AppError> {
    let _job = db::get_job(&state.pool, id).await?;
    let errors = db::get_job_errors(&state.pool, id).await?;
    Ok(Json(errors.into_iter().map(Into::into).collect()))
}

/// POST /api/imports/preview
pub async fn preview_import(
    State(state): State<AppStateRef>,
    Json(req): Json<PreviewRequest>,
) -> Result<Json<PreviewResponse>, AppError> {
    let handler = req
        .entity
        .as_ref()
        .and_then(|e| state.get_handler(e));

    let handler_ref = handler.as_ref().map(|h| h.as_ref() as &dyn crate::handler::ImportHandler);
    let (preview, validation_errors) =
        pipeline::preview(&req.data, req.filter.as_deref(), handler_ref)?;

    Ok(Json(PreviewResponse {
        preview,
        validation_errors,
    }))
}

/// GET /api/imports/:id/stream — SSE stream of import progress
pub async fn stream_import(
    State(state): State<AppStateRef>,
    Path(id): Path<Uuid>,
) -> Result<Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>>, AppError> {
    // Verify job exists
    let _job = db::get_job(&state.pool, id).await?;

    let pool = state.pool.clone();
    let stream = async_stream::stream! {
        loop {
            match db::get_job(&pool, id).await {
                Ok(job) => {
                    let progress = if job.total > 0 {
                        (job.processed + job.failed) as f64 / job.total as f64
                    } else {
                        0.0
                    };
                    let evt = ImportProgressEvent {
                        status: job.status.clone(),
                        total: job.total,
                        processed: job.processed,
                        failed: job.failed,
                        progress,
                    };
                    let json = serde_json::to_string(&evt).unwrap_or_default();
                    yield Ok::<_, Infallible>(Event::default().data(json));

                    if job.status == "completed" || job.status == "failed" {
                        break;
                    }
                }
                Err(_) => break,
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    };

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}
