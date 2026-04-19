use sqlx::PgPool;
use uuid::Uuid;

use crate::db;
use crate::error::AppError;
use crate::filter;
use crate::handler::ImportHandler;
use crate::models::ValidationError;

/// Process an import job asynchronously.
///
/// Pipeline: normalize (jaq) → validate → transform → persist
pub async fn process_job(
    pool: PgPool,
    job_id: Uuid,
    handler: &dyn ImportHandler,
) -> Result<(), AppError> {
    // Update status to processing
    db::update_job_status(&pool, job_id, "processing").await?;

    // Load job data
    let job = db::get_job(&pool, job_id).await?;
    let data = job
        .data
        .ok_or_else(|| AppError::BadRequest("No data attached to job".into()))?;

    // Step 1: Normalize via jaq filter
    let normalized = filter::apply_filter(&data, job.filter.as_deref())?;

    let total = normalized.len() as i32;
    db::update_job_total(&pool, job_id, total).await?;

    let batch_size = if job.batch_size > 0 { job.batch_size as usize } else { 100 };
    let mut processed = 0i32;
    let mut failed = 0i32;

    // Process in batches
    for (batch_idx, chunk) in normalized.chunks(batch_size).enumerate() {
        for (item_idx, item) in chunk.iter().enumerate() {
            let row_index = batch_idx * batch_size + item_idx;

            // Step 2: Validate
            if let Err(errors) = handler.validate(item) {
                failed += 1;
                let error_msg = errors.join("; ");
                db::insert_import_error(&pool, job_id, row_index as i32, &error_msg).await?;
                db::update_job_progress(&pool, job_id, processed, failed).await?;
                continue;
            }

            // Step 3 & 4: Transform + Persist
            if job.dry_run {
                processed += 1;
            } else {
                match handler.persist(item.clone(), &pool).await {
                    Ok(()) => processed += 1,
                    Err(e) => {
                        failed += 1;
                        db::insert_import_error(&pool, job_id, row_index as i32, &e).await?;
                    }
                }
            }

            db::update_job_progress(&pool, job_id, processed, failed).await?;
        }
    }

    // Update final status
    let final_status = if failed > 0 && processed == 0 {
        "failed"
    } else {
        "completed"
    };
    db::update_job_status(&pool, job_id, final_status).await?;

    Ok(())
}

/// Preview: run the normalize + validate pipeline without persisting.
pub fn preview(
    data: &serde_json::Value,
    filter_str: Option<&str>,
    handler: Option<&dyn ImportHandler>,
) -> Result<(Vec<serde_json::Value>, Vec<ValidationError>), AppError> {
    let normalized = filter::apply_filter(data, filter_str)?;

    let mut validation_errors = Vec::new();

    if let Some(handler) = handler {
        for (i, item) in normalized.iter().enumerate() {
            if let Err(errors) = handler.validate(item) {
                validation_errors.push(ValidationError {
                    row: i,
                    errors,
                });
            }
        }
    }

    Ok((normalized, validation_errors))
}
